package org.stronghold.hex.android;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
import android.util.JsonReader;
import android.util.JsonToken;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.math.BigDecimal;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.PublicKey;
import java.security.cert.CertificateFactory;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/** Checks and stages APK updates. Network and archive operations belong on a worker thread. */
public final class AndroidUpdater {
    private static final String RELEASE_PATH =
        "/zwleternal2005/Stronghold-Protocol-Codex-Hex/releases/download/";
    public static final String PRODUCTION_FEED =
        "https://github.com" + RELEASE_PATH + "android-updates/android-update.json";
    // An empty prefix selects GitHub directly. Each mirror wraps the full canonical URL.
    private static final String[] REQUEST_PREFIXES = {
        "", "https://gh-proxy.com/", "https://gh.ddlc.top/", "https://gh.nxnow.top/"
    };
    private static final int CONNECT_TIMEOUT_MS = 10_000;
    private static final int READ_TIMEOUT_MS = 20_000;
    private static final int FEED_TIMEOUT_MS = 6_000;
    private static final int MAX_FEED_BYTES = 64 * 1024;
    private static final long MAX_APK_BYTES = 2_000_000_000L;
    private static final long STAGED_APK_MAX_AGE_MS = 24L * 60 * 60 * 1000;
    private static final int MAX_REDIRECTS = 5;
    private static final String UUID_PATTERN = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
    private static final Pattern READY_APK = Pattern.compile("update-" + UUID_PATTERN + "\\.apk");
    private static final Pattern PARTIAL_APK = Pattern.compile("update-" + UUID_PATTERN + "\\.part\\.apk");
    private static final Pattern PARTIAL_CONTENT = Pattern.compile("content-" + UUID_PATTERN + "\\.part\\.zip");
    private static final Pattern SHA256 = Pattern.compile("[0-9a-fA-F]{64}");
    private static final AtomicBoolean DOWNLOADING = new AtomicBoolean();
    private static final long MAX_SEQUENCE = 9_007_199_254_740_991L;
    private static final Pattern CONTENT_VERSION = Pattern.compile("[0-9A-Za-z.-]{1,64}");
    private static final Pattern CONTENT_URL = Pattern.compile("https://github\\.com" + RELEASE_PATH
        + "android-v[0-9A-Za-z.-]+/[0-9A-Za-z][0-9A-Za-z._-]*\\.zip");

    private final Context context;
    private final AndroidContent content;
    private final URI feed;
    private final boolean debugFeed;

    public enum Status {
        UPDATE_AVAILABLE, UP_TO_DATE, NO_FEED, NETWORK_ERROR, INVALID_FEED, CANCELLED,
        DOWNLOAD_BUSY, DOWNLOAD_FAILED, INSUFFICIENT_STORAGE, VERIFICATION_FAILED, READY_TO_INSTALL, CONTENT_STAGED
    }

    public static final class Release {
        public final long versionCode;
        public final String versionName;
        public final String apkUrl;
        public final String sha256;
        public final long size;
        public final String notes;
        private final URI uri;

        private Release(long versionCode, String versionName, URI uri, String sha256, long size, String notes) {
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.uri = uri;
            this.apkUrl = uri.toASCIIString();
            this.sha256 = sha256;
            this.size = size;
            this.notes = notes;
        }
    }

    static final class ContentRelease {
        final long sequence, minApkCode, size;
        final String version, baseSha, targetSha, sha, signature;
        final URI uri;

        ContentRelease(long sequence, String version, long minApkCode, String baseSha, String targetSha,
                URI uri, String sha, long size, String signature) {
            this.sequence = sequence;
            this.version = version;
            this.minApkCode = minApkCode;
            this.baseSha = baseSha;
            this.targetSha = targetSha;
            this.uri = uri;
            this.sha = sha;
            this.size = size;
            this.signature = signature;
        }

        byte[] signedBytes() {
            return ("SP-ANDROID-CONTENT-1\n" + sequence + "\n" + version + "\n" + minApkCode + "\n"
                + baseSha + "\n" + targetSha + "\n" + uri.toASCIIString() + "\n" + sha + "\n" + size + "\n")
                .getBytes(StandardCharsets.UTF_8);
        }
    }

    private static final class Feed {
        final Release apk;
        final ContentRelease content;
        Feed(Release apk, ContentRelease content) { this.apk = apk; this.content = content; }
    }

    public static final class CheckResult {
        public final Status status;
        public final Release release;
        final ContentRelease content;
        public final String message;

        private CheckResult(Status status, Release release, ContentRelease content, String message) {
            this.status = status;
            this.release = release;
            this.content = content;
            this.message = message;
        }

        boolean incremental() { return content != null; }
        String version() { return incremental() ? content.version : release.versionName; }
        long size() { return incremental() ? content.size : release.size; }
        String notes() { return release == null ? "" : release.notes; }
    }

    public static final class DownloadResult {
        public final Status status;
        public final File apk;
        public final String message;

        private DownloadResult(Status status, File apk, String message) {
            this.status = status;
            this.apk = apk;
            this.message = message;
        }
    }

    /** Cancellation is observed between reads and after archive verification. */
    public static final class Cancellation {
        private volatile boolean cancelled;

        public void cancel() { cancelled = true; }
        public boolean isCancelled() { return cancelled; }
    }

    public interface ProgressListener {
        /** Called on the download worker. Each attempt starts at zero, with intermediate updates at most every 200 ms. */
        void onProgress(long downloadedBytes, long totalBytes);
    }

    public AndroidUpdater(Context context) {
        this(context, null);
    }

    public AndroidUpdater(Context context, String debugFeedOverride) {
        this.context = context.getApplicationContext();
        content = new AndroidContent(this.context);
        debugFeed = BuildInfo.DEBUG_WEBVIEW && debugFeedOverride != null;
        feed = debugFeed ? parseUri(debugFeedOverride) : URI.create(PRODUCTION_FEED);
    }

    public long installedVersionCode() {
        try {
            return versionCode(context.getPackageManager().getPackageInfo(context.getPackageName(), 0));
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException("Installed package info is unavailable", e);
        }
    }

    public CheckResult checkForUpdate() {
        return checkForUpdate(null);
    }

    public CheckResult checkForUpdate(Cancellation cancellation) {
        try {
            if (content.hasStagedUpdate()) return new CheckResult(Status.CONTENT_STAGED, null, null, "更新已就绪，下次进入游戏时启用。");
            Feed remote = fetchRelease(cancellation);
            checkCancelled(cancellation);
            long installed = installedVersionCode();
            ContentRelease delta = remote.content;
            if (delta != null && delta.minApkCode <= installed && BuildInfo.PAYLOAD_SHA256.equals(delta.baseSha)) {
                try {
                    if (!verifyContentSignature(delta)) {
                        if (remote.apk.versionCode <= installed) throw new UpdateFailure(Status.VERIFICATION_FAILED, "增量清单签名无效，已保留本机版本");
                    } else if (delta.sequence > content.latestSequence()) {
                        return new CheckResult(Status.UPDATE_AVAILABLE, remote.apk, delta, "发现游戏内容增量，无需重装 APK。");
                    } else if (remote.apk.versionCode <= installed) {
                        if (Long.valueOf(delta.sequence).equals(content.failedSequence())) {
                            return new CheckResult(Status.VERIFICATION_FAILED, null, null, "此增量未能启动，已恢复到上一可用版本。");
                        }
                        return new CheckResult(Status.UP_TO_DATE, null, null, "游戏内容已是最新可用版本。");
                    }
                } catch (UpdateFailure error) {
                    throw error;
                } catch (IOException error) {
                    if (remote.apk.versionCode <= installed) throw new UpdateFailure(Status.VERIFICATION_FAILED, "本机增量状态无法读取，已保留本机版本");
                }
            }
            if (remote.apk.versionCode > installed) return new CheckResult(Status.UPDATE_AVAILABLE, remote.apk, null, "发现新的安卓安装包");
            if (delta != null && (delta.minApkCode > installed || !BuildInfo.PAYLOAD_SHA256.equals(delta.baseSha))) {
                return new CheckResult(Status.UP_TO_DATE, null, null, "当前安卓包没有可用的兼容增量。");
            }
            return new CheckResult(Status.UP_TO_DATE, null, null, "当前已是最新版本");
        } catch (UpdateFailure e) {
            return new CheckResult(e.status, null, null, e.getMessage());
        }
    }

    String contentVersion() { return content.displayVersion(); }
    String stagedContentVersion() { return content.stagedVersion(); }
    boolean hasStagedContent() { return content.hasStagedUpdate(); }

    private Feed fetchRelease(Cancellation cancellation) throws UpdateFailure {
        UpdateFailure failure = null;
        for (int route = 0; route < routeCount(); route++) {
            HttpURLConnection connection = null;
            long deadline = SystemClock.elapsedRealtime() + FEED_TIMEOUT_MS;
            try {
                connection = open(feed, route, true, cancellation, deadline);
                return parseRelease(readFeed(connection, cancellation, deadline));
            } catch (UpdateFailure e) {
                checkCancelled(cancellation);
                if (!isRouteFailure(e)) throw e;
                failure = preferredFailure(failure, e);
            } finally {
                if (connection != null) connection.disconnect();
            }
        }
        checkCancelled(cancellation);
        throw exhaustedRoutes(failure);
    }

    public DownloadResult download(Release release, Cancellation cancellation, ProgressListener progress) {
        if (release == null) return new DownloadResult(Status.INVALID_FEED, null, "没有可下载的更新");
        if (!DOWNLOADING.compareAndSet(false, true)) {
            return new DownloadResult(Status.DOWNLOAD_BUSY, null, "已有更新正在下载");
        }
        File partial = null;
        try {
            checkCancelled(cancellation);
            if (release.versionCode <= installedVersionCode()) {
                return new DownloadResult(Status.UP_TO_DATE, null, "当前已是最新版本");
            }
            File directory = updateDirectory(context).getCanonicalFile();
            if (!directory.isDirectory() && !directory.mkdirs()) {
                throw new UpdateFailure(Status.DOWNLOAD_FAILED, "无法创建更新下载目录");
            }
            pruneStagedFiles(directory);
            if (directory.getUsableSpace() < release.size) {
                throw new UpdateFailure(Status.INSUFFICIENT_STORAGE, "可用存储空间不足，无法下载更新");
            }
            String name = "update-" + UUID.randomUUID();
            partial = new File(directory, name + ".part.apk");
            fetchAsset(release.uri, release.size, release.sha256, "安装包", partial, cancellation, progress);
            checkCancelled(cancellation);
            verifyArchive(partial, release);
            checkCancelled(cancellation);
            File apk = new File(directory, name + ".apk");
            if (!partial.renameTo(apk)) {
                throw new UpdateFailure(Status.DOWNLOAD_FAILED, "无法保存已校验的安装包");
            }
            partial = null;
            return new DownloadResult(Status.READY_TO_INSTALL, apk, "更新已下载并通过校验");
        } catch (UpdateFailure e) {
            return new DownloadResult(e.status, null, e.getMessage());
        } catch (IOException e) {
            if (isCancelled(cancellation)) {
                return new DownloadResult(Status.CANCELLED, null, "已取消更新");
            }
            return new DownloadResult(Status.DOWNLOAD_FAILED, null, "无法写入安装包，请检查可用存储空间");
        } finally {
            if (partial != null) partial.delete();
            DOWNLOADING.set(false);
        }
    }

    DownloadResult downloadContent(ContentRelease release, Cancellation cancellation, ProgressListener progress) {
        if (release == null) return new DownloadResult(Status.INVALID_FEED, null, "没有可下载的增量更新");
        if (!DOWNLOADING.compareAndSet(false, true)) return new DownloadResult(Status.DOWNLOAD_BUSY, null, "已有更新正在下载");
        File partial = null;
        try {
            checkCancelled(cancellation);
            if (!BuildInfo.PAYLOAD_SHA256.equals(release.baseSha) || release.minApkCode > installedVersionCode()
                    || !verifyContentSignature(release)) {
                throw new UpdateFailure(Status.VERIFICATION_FAILED, "增量包不适用于当前安卓版本或签名无效");
            }
            if (release.sequence <= content.latestSequence()) return new DownloadResult(Status.UP_TO_DATE, null, "此内容版本已处理");
            File directory = updateDirectory(context).getCanonicalFile();
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("无法创建增量下载目录");
            pruneStagedFiles(directory);
            if (directory.getUsableSpace() < release.size) throw new AndroidDelta.NoSpace();
            partial = new File(directory, "content-" + UUID.randomUUID() + ".part.zip");
            fetchAsset(release.uri, release.size, release.sha, "增量包", partial, cancellation, progress);
            content.stage(partial, release.sequence, release.version, release.baseSha, release.targetSha,
                () -> checkCancelled(cancellation), message -> android.util.Log.i("StrongholdContent", message));
            return new DownloadResult(Status.CONTENT_STAGED, null, "增量更新已就绪，进入游戏时启用，无需重装 APK。");
        } catch (UpdateFailure error) {
            return new DownloadResult(error.status, null, error.getMessage());
        } catch (AndroidDelta.NoSpace error) {
            return new DownloadResult(Status.INSUFFICIENT_STORAGE, null, error.getMessage());
        } catch (IOException | RuntimeException error) {
            if (isCancelled(cancellation)) return new DownloadResult(Status.CANCELLED, null, "已取消更新");
            android.util.Log.w("StrongholdContent", "Content update not staged", error);
            return new DownloadResult(Status.DOWNLOAD_FAILED, null, "无法应用增量，已保留本机版本。请检查可用空间后重试。");
        } finally {
            if (partial != null) partial.delete();
            DOWNLOADING.set(false);
        }
    }

    private void fetchAsset(URI uri, long size, String sha, String label, File partial,
            Cancellation cancellation, ProgressListener progress) throws IOException {
        UpdateFailure failure = null;
        for (int route = 0; route < routeCount(); route++) {
            checkCancelled(cancellation);
            if (progress != null) progress.onProgress(0, size);
            HttpURLConnection connection = null;
            try {
                connection = open(uri, route, false, cancellation, 0);
                long contentLength = connection.getContentLengthLong();
                if (contentLength >= 0 && contentLength != size) {
                    throw new UpdateFailure(Status.VERIFICATION_FAILED, label + "大小与更新清单不符");
                }
                streamAsset(connection, size, sha, label, partial, cancellation, progress);
                return;
            } catch (UpdateFailure e) {
                checkCancelled(cancellation);
                if (!isRouteFailure(e)) throw e;
                failure = preferredFailure(failure, e);
            } finally {
                if (connection != null) connection.disconnect();
            }
            if (partial.exists() && !partial.delete()) {
                throw new UpdateFailure(Status.DOWNLOAD_FAILED, "无法清理未完成的安装包");
            }
        }
        checkCancelled(cancellation);
        throw exhaustedRoutes(failure);
    }

    public boolean canRequestPackageInstalls() {
        return Build.VERSION.SDK_INT < 26 || context.getPackageManager().canRequestPackageInstalls();
    }

    /** Available on API 26 and later. */
    public Intent unknownSourcesSettingsIntent() {
        return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.fromParts("package", context.getPackageName(), null));
    }

    @SuppressWarnings("deprecation")
    public Intent installIntent(File apk) {
        if (apk == null) throw new IllegalArgumentException("No verified update APK");
        File staged = stagedApk(context, apk.getName());
        if (staged == null || !staged.equals(apk.getAbsoluteFile())) {
            throw new IllegalArgumentException("Verified update APK is unavailable");
        }
        Uri uri = new Uri.Builder().scheme("content").authority(updateAuthority(context))
            .appendPath(staged.getName()).build();
        Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(uri, UpdateFileProvider.APK_TYPE);
        intent.setClipData(ClipData.newRawUri("APK", uri));
        return intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    static String updateAuthority(Context context) {
        return context.getPackageName() + ".updates";
    }

    static File stagedApk(Context context, String name) {
        if (name == null || !READY_APK.matcher(name).matches()) return null;
        try {
            File directory = updateDirectory(context).getCanonicalFile();
            File file = new File(directory, name);
            return file.equals(file.getCanonicalFile()) && file.isFile() ? file : null;
        } catch (IOException e) {
            return null;
        }
    }

    private static File updateDirectory(Context context) {
        return new File(context.getCacheDir(), "android-updates");
    }

    private static void pruneStagedFiles(File directory) {
        File[] files = directory.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - STAGED_APK_MAX_AGE_MS;
        for (File file : files) {
            String name = file.getName();
            if (PARTIAL_APK.matcher(name).matches() || PARTIAL_CONTENT.matcher(name).matches()
                || (READY_APK.matcher(name).matches() && file.lastModified() < cutoff)) {
                file.delete();
            }
        }
    }

    private int routeCount() {
        return debugFeed ? 1 : REQUEST_PREFIXES.length;
    }

    private static boolean isRouteFailure(UpdateFailure failure) {
        return failure.status == Status.NETWORK_ERROR || failure.status == Status.INVALID_FEED
            || failure.status == Status.VERIFICATION_FAILED;
    }

    private static UpdateFailure preferredFailure(UpdateFailure current, UpdateFailure next) {
        return current == null || current.status == Status.NETWORK_ERROR ? next : current;
    }

    private UpdateFailure exhaustedRoutes(UpdateFailure failure) {
        if (debugFeed || REQUEST_PREFIXES.length == 1) return failure;
        return new UpdateFailure(failure.status, "GitHub 直连及镜像均未成功。" + failure.getMessage());
    }

    private HttpURLConnection open(URI uri, int route, boolean forFeed, Cancellation cancellation, long deadline)
        throws UpdateFailure {
        checkCancelled(cancellation);
        if (!isInitialUrlAllowed(uri)) throw new UpdateFailure(Status.INVALID_FEED, "更新地址无效");
        URI mirror = null;
        URI request = uri;
        if (route != 0) {
            mirror = parseUri(REQUEST_PREFIXES[route]);
            if (!isHttps(mirror) || mirror.getRawQuery() != null || !mirror.getRawPath().endsWith("/")) {
                throw new UpdateFailure(Status.INVALID_FEED, "更新镜像地址无效");
            }
            request = parseUri(mirror.toASCIIString() + uri.toASCIIString());
            if (!sameUrl(uri, mirrorTarget(request, mirror))) {
                throw new UpdateFailure(Status.INVALID_FEED, "更新镜像地址无效");
            }
        }
        for (int redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
            checkCancelled(cancellation);
            HttpURLConnection connection = null;
            boolean keepOpen = false;
            try {
                int connectTimeout = timeout(CONNECT_TIMEOUT_MS, deadline);
                int readTimeout = timeout(READ_TIMEOUT_MS, deadline);
                connection = (HttpURLConnection) (debugFeed
                    ? request.toURL().openConnection(Proxy.NO_PROXY) : request.toURL().openConnection());
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(connectTimeout);
                connection.setReadTimeout(readTimeout);
                connection.setUseCaches(false);
                connection.setRequestProperty("Accept-Encoding", "identity");
                int code = connection.getResponseCode();
                checkCancelled(cancellation);
                if (code == HttpURLConnection.HTTP_OK) {
                    String encoding = connection.getContentEncoding();
                    if (encoding != null && !"identity".equalsIgnoreCase(encoding)) {
                        throw new UpdateFailure(forFeed ? Status.INVALID_FEED : Status.VERIFICATION_FAILED,
                            "更新服务器返回了不支持的内容编码");
                    }
                    keepOpen = true;
                    return connection;
                }
                if (isRedirect(code)) {
                    String location = connection.getHeaderField("Location");
                    URI redirect = location == null ? null : parseUri(location);
                    request = redirect == null ? null : request.resolve(redirect);
                    if (!isRedirectUrlAllowed(request, uri, mirror)) {
                        throw new UpdateFailure(Status.INVALID_FEED, "更新服务器返回了不受信任的跳转地址");
                    }
                    continue;
                }
                if (forFeed && (code == HttpURLConnection.HTTP_NOT_FOUND || code == HttpURLConnection.HTTP_GONE)
                        && (debugFeed || (route == 0 && uri.equals(request)))) {
                    throw new UpdateFailure(Status.NO_FEED, "暂未发布安卓更新");
                }
                throw new UpdateFailure(Status.NETWORK_ERROR, "更新服务器暂不可用（HTTP " + code + "）");
            } catch (UpdateFailure e) {
                throw e;
            } catch (IOException e) {
                checkCancelled(cancellation);
                throw new UpdateFailure(Status.NETWORK_ERROR, "无法连接更新服务器，请检查网络后重试");
            } finally {
                if (connection != null && !keepOpen) connection.disconnect();
            }
        }
        throw new UpdateFailure(Status.NETWORK_ERROR, "更新服务器跳转次数过多");
    }

    private boolean isInitialUrlAllowed(URI uri) {
        return debugFeed ? isDebugOrigin(uri) : isGithubRelease(uri);
    }

    private boolean isRedirectUrlAllowed(URI request, URI canonical, URI mirror) {
        if (mirror == null) return isRedirectUrlAllowed(request);
        if (sameUrl(canonical, request) || isGithubAsset(request)) return true;

        // Some mirrors wrap the signed GitHub asset URL instead of serving it directly.
        URI target = mirrorTarget(request, mirror);
        return sameUrl(canonical, target) || isGithubAsset(target);
    }

    private boolean isRedirectUrlAllowed(URI uri) {
        return debugFeed ? isDebugOrigin(uri) : isGithubRelease(uri) || isGithubAsset(uri);
    }

    private static URI mirrorTarget(URI request, URI mirror) {
        if (!isHttps(request) || !mirror.getHost().equalsIgnoreCase(request.getHost())) return null;
        String prefix = mirror.getRawPath();
        String path = request.getRawPath();
        if (!path.startsWith(prefix)) return null;
        String query = request.getRawQuery();
        return parseUri(path.substring(prefix.length()) + (query == null ? "" : "?" + query));
    }

    private static boolean sameUrl(URI canonical, URI request) {
        return request != null && (canonical.equals(request) || canonical.toASCIIString().equals(request.toASCIIString()));
    }

    private static boolean isGithubAsset(URI uri) {
        return isHttps(uri) && (("release-assets.githubusercontent.com".equalsIgnoreCase(uri.getHost())
                && isAssetPath(uri, "/github-production-release-asset/"))
            || ("objects.githubusercontent.com".equalsIgnoreCase(uri.getHost())
                && isAssetPath(uri, "/github-production-release-asset-2e65be/")));
    }

    private boolean isDebugOrigin(URI uri) {
        return feed != null && uri != null && "http".equalsIgnoreCase(uri.getScheme())
            && "127.0.0.1".equals(uri.getHost()) && uri.getPort() > 0 && uri.getPort() <= 65535
            && uri.getPort() == feed.getPort() && uri.getRawUserInfo() == null && uri.getRawFragment() == null;
    }

    private static boolean isHttps(URI uri) {
        return uri != null && "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && uri.getRawUserInfo() == null && uri.getRawFragment() == null;
    }

    private static boolean isGithubRelease(URI uri) {
        return isHttps(uri) && "github.com".equalsIgnoreCase(uri.getHost()) && isAssetPath(uri, RELEASE_PATH);
    }

    private static boolean isAssetPath(URI uri, String prefix) {
        if (!uri.getRawPath().startsWith(prefix)) return false;
        String[] segments = uri.getPath().substring(prefix.length()).split("/", -1);
        if (segments.length != 2) return false;
        for (String segment : segments) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment) || segment.indexOf('\\') >= 0) {
                return false;
            }
            for (int i = 0; i < segment.length(); i++) {
                if (Character.isISOControl(segment.charAt(i))) return false;
            }
        }
        return true;
    }

    private static boolean isRedirect(int code) {
        return code == 301 || code == 302 || code == 303 || code == 307 || code == 308;
    }

    private static URI parseUri(String value) {
        try {
            return new URI(value);
        } catch (URISyntaxException e) {
            return null;
        }
    }

    private static byte[] readFeed(HttpURLConnection connection, Cancellation cancellation, long deadline)
        throws UpdateFailure {
        if (connection.getContentLengthLong() > MAX_FEED_BYTES) {
            throw new UpdateFailure(Status.INVALID_FEED, "更新清单超出大小限制");
        }
        try (InputStream input = connection.getInputStream()) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int length;
            while ((length = input.read(buffer)) != -1) {
                checkCancelled(cancellation);
                timeout(READ_TIMEOUT_MS, deadline);
                if (length > MAX_FEED_BYTES - bytes.size()) {
                    throw new UpdateFailure(Status.INVALID_FEED, "更新清单超出大小限制");
                }
                bytes.write(buffer, 0, length);
            }
            timeout(READ_TIMEOUT_MS, deadline);
            return bytes.toByteArray();
        } catch (UpdateFailure e) {
            throw e;
        } catch (IOException e) {
            checkCancelled(cancellation);
            throw new UpdateFailure(Status.NETWORK_ERROR, "读取更新清单失败，请检查网络后重试");
        }
    }

    private Feed parseRelease(byte[] bytes) throws UpdateFailure {
        long versionCode = 0;
        long size = 0;
        String versionName = "";
        String sha256 = "";
        String notes = "";
        URI apk = null;
        ContentRelease delta = null;
        Set<String> keys = new HashSet<>();
        try (JsonReader json = new JsonReader(new InputStreamReader(new ByteArrayInputStream(bytes),
                StandardCharsets.UTF_8.newDecoder()))) {
            json.beginObject();
            while (json.hasNext()) {
                String name = json.nextName();
                if (!keys.add(name)) throw new IOException("Duplicate update field");
                switch (name) {
                    case "versionCode": versionCode = readInteger(json); break;
                    case "versionName": versionName = readString(json); break;
                    case "apkUrl": apk = parseUri(readString(json)); break;
                    case "sha256": sha256 = readString(json); break;
                    case "size": size = readInteger(json); break;
                    case "notes": notes = readString(json); break;
                    case "content": delta = parseContent(json); break;
                    default: json.skipValue();
                }
            }
            json.endObject();
            if (json.peek() != JsonToken.END_DOCUMENT || versionCode <= 0 || versionName.trim().isEmpty()
                || size <= 0 || size > MAX_APK_BYTES || !SHA256.matcher(sha256).matches()
                || !isInitialUrlAllowed(apk)) throw new IOException("Invalid update fields");
        } catch (IOException | IllegalStateException | IllegalArgumentException | ArithmeticException e) {
            throw new UpdateFailure(Status.INVALID_FEED, "更新清单格式不正确");
        }
        return new Feed(new Release(versionCode, versionName, apk, sha256, size, notes), delta);
    }

    private ContentRelease parseContent(JsonReader json) throws IOException {
        long schema = 0, sequence = 0, minCode = 0, size = 0;
        String version = "", base = "", target = "", url = "", sha = "", signature = "";
        Set<String> keys = new HashSet<>();
        json.beginObject();
        while (json.hasNext()) {
            String name = json.nextName();
            if (!keys.add(name)) throw new IOException("Duplicate content field");
            switch (name) {
                case "schema": schema = readInteger(json); break;
                case "sequence": sequence = readInteger(json); break;
                case "version": version = readString(json); break;
                case "minApkCode": minCode = readInteger(json); break;
                case "baseSha256": base = readString(json); break;
                case "targetSha256": target = readString(json); break;
                case "url": url = readString(json); break;
                case "sha256": sha = readString(json); break;
                case "size": size = readInteger(json); break;
                case "signature": signature = readString(json); break;
                default: json.skipValue();
            }
        }
        json.endObject();
        if (schema != 1) return null; // New schemas may require a shell upgrade.
        URI uri = parseUri(url);
        if (sequence <= 0 || sequence > MAX_SEQUENCE || minCode <= 0 || minCode > MAX_SEQUENCE
                || !CONTENT_VERSION.matcher(version).matches() || !AndroidDelta.SHA.matcher(base).matches()
                || !AndroidDelta.SHA.matcher(target).matches() || !AndroidDelta.SHA.matcher(sha).matches()
                || size < 1 || size > MAX_APK_BYTES || signature.length() > 2048 || signature.isEmpty()
                || !isInitialUrlAllowed(uri) || (!debugFeed && !CONTENT_URL.matcher(url).matches())) {
            throw new IOException("Invalid content fields");
        }
        return new ContentRelease(sequence, version, minCode, base, target, uri, sha, size, signature);
    }

    @SuppressWarnings("deprecation")
    private boolean verifyContentSignature(ContentRelease release) {
        try {
            int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            Signature[] installed = signers(context.getPackageManager().getPackageInfo(context.getPackageName(), flags));
            if (installed == null || installed.length != 1) return false;
            PublicKey key = CertificateFactory.getInstance("X.509").generateCertificate(
                new ByteArrayInputStream(installed[0].toByteArray())).getPublicKey();
            java.security.Signature verifier = java.security.Signature.getInstance("SHA256withRSA");
            verifier.initVerify(key);
            verifier.update(release.signedBytes());
            return verifier.verify(Base64.decode(release.signature, Base64.NO_WRAP));
        } catch (GeneralSecurityException | PackageManager.NameNotFoundException | IllegalArgumentException error) {
            return false;
        }
    }

    static long readInteger(JsonReader json) throws IOException {
        if (json.peek() != JsonToken.NUMBER) throw new IOException("Expected a number");
        return new BigDecimal(json.nextString()).longValueExact();
    }

    static String readString(JsonReader json) throws IOException {
        if (json.peek() != JsonToken.STRING) throw new IOException("Expected a string");
        return json.nextString();
    }

    private static void streamAsset(HttpURLConnection connection, long size, String sha, String label, File partial,
            Cancellation cancellation, ProgressListener progress) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is unavailable", e);
        }
        byte[] buffer = new byte[128 * 1024];
        long copied = 0;
        long lastProgress = SystemClock.elapsedRealtime();
        try (InputStream input = downloadStream(connection, cancellation);
             FileOutputStream output = new FileOutputStream(partial)) {
            while (true) {
                checkCancelled(cancellation);
                int length;
                try {
                    length = input.read(buffer);
                } catch (IOException e) {
                    checkCancelled(cancellation);
                    throw new UpdateFailure(Status.NETWORK_ERROR, "下载连接中断，请检查网络后重试");
                }
                checkCancelled(cancellation);
                if (length == -1) break;
                if (length > size - copied) {
                    throw new UpdateFailure(Status.VERIFICATION_FAILED, label + "大小与更新清单不符");
                }
                output.write(buffer, 0, length);
                digest.update(buffer, 0, length);
                copied += length;
                long now = SystemClock.elapsedRealtime();
                if (progress != null && copied < size && now - lastProgress >= 200) {
                    progress.onProgress(copied, size);
                    lastProgress = now;
                }
            }
            if (copied != size) throw new UpdateFailure(Status.VERIFICATION_FAILED, label + "大小与更新清单不符");
            if (!MessageDigest.isEqual(digest.digest(), decodeSha256(sha))) {
                throw new UpdateFailure(Status.VERIFICATION_FAILED, label + " SHA-256 校验失败");
            }
        }
        if (progress != null) progress.onProgress(copied, size);
    }

    private static InputStream downloadStream(HttpURLConnection connection, Cancellation cancellation)
        throws UpdateFailure {
        try {
            return connection.getInputStream();
        } catch (IOException e) {
            checkCancelled(cancellation);
            throw new UpdateFailure(Status.NETWORK_ERROR, "无法读取安装包，请检查网络后重试");
        }
    }

    private static byte[] decodeSha256(String value) {
        byte[] bytes = new byte[32];
        for (int i = 0; i < bytes.length; i++) {
            bytes[i] = (byte) ((Character.digit(value.charAt(2 * i), 16) << 4)
                | Character.digit(value.charAt(2 * i + 1), 16));
        }
        return bytes;
    }

    @SuppressWarnings("deprecation")
    private void verifyArchive(File file, Release release) throws UpdateFailure {
        PackageManager manager = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28
            ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo archive;
        PackageInfo installed;
        try {
            archive = manager.getPackageArchiveInfo(file.getAbsolutePath(), flags);
            installed = manager.getPackageInfo(context.getPackageName(), flags);
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            throw new UpdateFailure(Status.VERIFICATION_FAILED, "无法验证安装包信息和签名");
        }
        if (archive == null || !context.getPackageName().equals(archive.packageName)) {
            throw new UpdateFailure(Status.VERIFICATION_FAILED, "安装包无法识别或与当前应用不符");
        }
        if (versionCode(archive) != release.versionCode || versionCode(archive) <= versionCode(installed)) {
            throw new UpdateFailure(Status.VERIFICATION_FAILED, "安装包版本与更新清单不符或已经过期");
        }
        Signature[] archiveSigners = signers(archive);
        Signature[] installedSigners = signers(installed);
        if (archiveSigners == null || archiveSigners.length == 0 || installedSigners == null
            || !new HashSet<>(Arrays.asList(archiveSigners)).equals(new HashSet<>(Arrays.asList(installedSigners)))) {
            throw new UpdateFailure(Status.VERIFICATION_FAILED, "安装包签名与当前应用不符");
        }
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signers(PackageInfo info) {
        if (Build.VERSION.SDK_INT < 28) return info.signatures;
        return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
    }

    @SuppressWarnings("deprecation")
    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static int timeout(int normal, long deadline) throws UpdateFailure {
        if (deadline == 0) return normal;
        long remaining = deadline - SystemClock.elapsedRealtime();
        if (remaining <= 0) throw new UpdateFailure(Status.NETWORK_ERROR, "检查更新超时，请稍后重试");
        return (int) Math.min(normal, remaining);
    }

    private static boolean isCancelled(Cancellation cancellation) {
        return (cancellation != null && cancellation.isCancelled()) || Thread.currentThread().isInterrupted();
    }

    private static void checkCancelled(Cancellation cancellation) throws UpdateFailure {
        if (isCancelled(cancellation)) throw new UpdateFailure(Status.CANCELLED, "已取消更新");
    }

    private static final class UpdateFailure extends IOException {
        private static final long serialVersionUID = 1L;
        final Status status;

        UpdateFailure(Status status, String message) {
            super(message);
            this.status = status;
        }
    }
}
