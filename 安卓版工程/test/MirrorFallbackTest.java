package org.stronghold.hex.android;

import android.content.Context;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLStreamHandler;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Deque;
import java.util.List;

import static org.stronghold.hex.android.AndroidUpdater.Status.*;

/** Runs with the updater's host-side Android stubs and real JsonReader. */
public final class MirrorFallbackTest {
    private static final String FEED = AndroidUpdater.PRODUCTION_FEED;
    private static final String APK = FEED.replace("android-updates/android-update.json", "android-v2/game.apk");
    private static final String FIRST = "https://gh-proxy.com/";
    private static final String SECOND = "https://gh.ddlc.top/";
    private static final String THIRD = "https://gh.nxnow.top/";
    private static final String ASSET = "https://release-assets.githubusercontent.com/github-production-release-asset/123/456?sig=example";
    private static final byte[] APK_BYTES = "signed update fixture".getBytes(StandardCharsets.UTF_8);
    private static final Deque<Response> RESPONSES = new ArrayDeque<>();
    private static int assertions;

    public static void main(String[] args) throws Exception {
        URL.setURLStreamHandlerFactory(protocol -> "https".equals(protocol) ? new URLStreamHandler() {
            @Override protected HttpURLConnection openConnection(URL url) {
                Response response = RESPONSES.pollFirst();
                if (response == null || !response.url.equals(url.toString())) {
                    throw new AssertionError("Unexpected request: " + url + ", expected "
                        + (response == null ? "no request" : response.url));
                }
                return new HttpURLConnection(url) {
                    @Override public int getResponseCode() throws IOException {
                        if (response.code == 0) throw new IOException("Connection failed");
                        return response.code;
                    }
                    @Override public String getHeaderField(String name) {
                        return "Location".equals(name) ? response.location : null;
                    }
                    @Override public long getContentLengthLong() { return response.body == null ? -1 : response.body.length; }
                    @Override public InputStream getInputStream() { return new ByteArrayInputStream(response.body); }
                    @Override public void disconnect() {}
                    @Override public boolean usingProxy() { return false; }
                    @Override public void connect() {}
                };
            }
        } : null);

        File cache = Files.createTempDirectory("mirror-updater-").toFile();
        Context context = new Context(cache);
        AndroidUpdater updater = new AndroidUpdater(context);
        try {
            respond(FEED, 404);
            require(updater.checkForUpdate().status == NO_FEED, "GitHub feed 404 is terminal");

            AndroidUpdater.Cancellation cancelledCheck = new AndroidUpdater.Cancellation();
            cancelledCheck.cancel();
            require(updater.checkForUpdate(cancelledCheck).status == CANCELLED, "cancelled check performs no request");

            redirect(FEED, ASSET);
            respond(ASSET, 404);
            respond(FIRST + FEED, 404);
            respond(SECOND + FEED, 503);
            respond(THIRD + FEED, 503);
            AndroidUpdater.CheckResult unavailable = updater.checkForUpdate();
            require(unavailable.status == NETWORK_ERROR && unavailable.message.contains("镜像"),
                "redirected and mirror 404 responses stay delivery errors");

            body(FEED, manifest(APK));
            require(updater.checkForUpdate().status == UPDATE_AVAILABLE, "direct success skips mirrors");

            respond(FEED, 0);
            body(FIRST + FEED, manifest(SECOND + APK));
            redirect(SECOND + FEED, SECOND + ASSET);
            body(SECOND + ASSET, manifest(APK));
            AndroidUpdater.CheckResult checked = updater.checkForUpdate();
            require(checked.status == UPDATE_AVAILABLE && checked.release.apkUrl.equals(APK),
                "network fallback rejects a manifest mirror URL and accepts a wrapped GitHub CDN redirect");

            for (String forbidden : Arrays.asList(SECOND + FEED, FIRST + "https://example.org/a/b",
                    FIRST + APK, FIRST + "login", FIRST.replace("https:", "http:") + FEED)) {
                respond(FEED, 503);
                redirect(FIRST + FEED, forbidden);
                body(SECOND + FEED, manifest(APK));
                require(updater.checkForUpdate().status == UPDATE_AVAILABLE, "mirror redirect blocked: " + forbidden);
            }

            redirect(FEED, SECOND + FEED);
            body(FIRST + FEED, manifest(APK));
            require(updater.checkForUpdate().status == UPDATE_AVAILABLE, "direct route cannot redirect into a mirror");

            body(APK, new byte[APK_BYTES.length]);
            body(FIRST + APK, new byte[APK_BYTES.length - 1]);
            respond(SECOND + APK, 503);
            redirect(THIRD + APK, ASSET);
            body(ASSET, APK_BYTES);
            List<Long> progress = new ArrayList<>();
            AndroidUpdater.DownloadResult result = updater.download(checked.release, null, (count, size) -> progress.add(count));
            require(result.status == READY_TO_INSTALL && Arrays.equals(Files.readAllBytes(result.apk.toPath()), APK_BYTES),
                "hash and size mismatches fall back to verified download");
            require(progress.equals(Arrays.asList(0L, 0L, 0L, 0L, (long) APK_BYTES.length)), "each download attempt resets progress");
            require(result.apk.getParentFile().list().length == 1, "only the verified package is staged");

            body(APK, new byte[APK_BYTES.length]);
            respond(FIRST + APK, 404);
            respond(SECOND + APK, 503);
            respond(THIRD + APK, 503);
            AndroidUpdater.DownloadResult corrupt = updater.download(checked.release, null, null);
            require(corrupt.status == VERIFICATION_FAILED && corrupt.message.contains("SHA-256")
                && result.apk.getParentFile().list().length == 1, "exhausted routes preserve integrity failure and discard partials");

            respond(APK, 503);
            AndroidUpdater.Cancellation cancellation = new AndroidUpdater.Cancellation();
            progress.clear();
            AndroidUpdater.DownloadResult cancelled = updater.download(checked.release, cancellation, (count, size) -> {
                progress.add(count);
                if (progress.size() == 2) cancellation.cancel();
            });
            require(cancelled.status == CANCELLED && progress.equals(Arrays.asList(0L, 0L)),
                "cancellation prevents the mirror request");

            body(APK, APK_BYTES);
            context.getPackageManager().badSigner = true;
            require(updater.download(checked.release, null, null).status == VERIFICATION_FAILED,
                "APK signer rejection is terminal");
            require(RESPONSES.isEmpty(), "all expected requests observed");
            System.out.println("PASS " + assertions + " mirror fallback assertions");
        } finally {
            File updateDir = new File(cache, "android-updates");
            File[] files = updateDir.listFiles();
            if (files != null) for (File file : files) Files.delete(file.toPath());
            Files.deleteIfExists(updateDir.toPath());
            Files.delete(cache.toPath());
        }
    }

    private static byte[] manifest(String apk) throws Exception {
        StringBuilder hex = new StringBuilder();
        for (byte digestByte : MessageDigest.getInstance("SHA-256").digest(APK_BYTES)) {
            hex.append(String.format("%02x", digestByte));
        }
        String json = "{\"versionCode\":20302,\"versionName\":\"new\",\"apkUrl\":\"" + apk
            + "\",\"sha256\":\"" + hex + "\",\"size\":" + APK_BYTES.length + "}";
        return json.getBytes(StandardCharsets.UTF_8);
    }

    private static void respond(String url, int code) { RESPONSES.add(new Response(url, code, null, null)); }
    private static void redirect(String url, String location) { RESPONSES.add(new Response(url, 302, null, location)); }
    private static void body(String url, byte[] data) { RESPONSES.add(new Response(url, 200, data, null)); }

    private static void require(boolean passed, String detail) {
        if (!passed) throw new AssertionError(detail);
        assertions++;
    }

    private static final class Response {
        final String url;
        final int code;
        final byte[] body;
        final String location;

        Response(String url, int code, byte[] body, String location) {
            this.url = url;
            this.code = code;
            this.body = body;
            this.location = location;
        }
    }
}
