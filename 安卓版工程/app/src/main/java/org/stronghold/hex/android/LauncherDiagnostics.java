package org.stronghold.hex.android;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;
import android.os.Build;
import android.text.TextUtils;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class LauncherDiagnostics {
    private static final String GAME_ASSET = "game.zip";
    private static final int LOG_LIMIT = 40;
    private final MainActivity activity;
    private final AssetManager assets;
    private final String apkPath;
    private final ExecutorService workers = Executors.newFixedThreadPool(2);
    private final ArrayDeque<String> logs = new ArrayDeque<>();
    private final SimpleDateFormat time = new SimpleDateFormat("HH:mm:ss", Locale.ROOT);
    private final String environment = "Android " + Build.VERSION.RELEASE + " · API " + Build.VERSION.SDK_INT
        + " · CPU " + TextUtils.join(", ", Build.SUPPORTED_ABIS);
    private String files = "game.zip · 待检查";
    private String service = "本机服务未启动";
    private String serviceHealth = "";
    private String verifyStatus = "尚未校验";
    private String diagnostic = "";
    private String lastLog = "";
    private boolean checkingHealth;
    private boolean reportHealth;
    private boolean verifying;
    private boolean closed;
    private int serviceRevision;

    LauncherDiagnostics(MainActivity activity) {
        this.activity = activity;
        assets = activity.getAssets();
        apkPath = activity.getPackageResourcePath();
    }

    void renderInto(JSONObject state) throws JSONException {
        state.put("environment", environment);
        state.put("files", files);
        state.put("service", service + serviceHealth);
        state.put("verifyStatus", verifyStatus);
        state.put("verifying", verifying);
        state.put("checkingHealth", checkingHealth);
        state.put("logs", new JSONArray(logs));
        state.put("diagnostic", diagnostic);
    }

    void setService(String status) {
        if (service.equals(status)) return;
        service = status;
        serviceHealth = "";
        serviceRevision++;
    }

    // Only launcher-owned messages and validated status text may enter the shareable history.
    void record(String text) {
        if (text.isEmpty() || text.equals(lastLog)) return;
        if (logs.size() == LOG_LIMIT) logs.removeFirst();
        logs.addLast(time.format(new Date()) + "  " + text);
        lastLog = text;
    }

    void recordStatus(String text) {
        switch (text) {
            case "正在准备本机游戏资源…":
            case "正在准备离线资源…":
            case "首次打开，正在解包离线素材…":
            case "正在启动本机服务…":
            case "正在连接云服并核对本机游戏资源…":
                record(text);
                break;
            default:
                if (text.matches("正在解包离线素材（[1-9][0-9]{0,5}000 个文件）…")) record(text);
                break;
        }
    }

    void clearLog() {
        logs.clear();
        lastLog = "";
        diagnostic = "已清空启动器日志。";
        activity.renderLauncher();
    }

    void report(String text) {
        diagnostic = text;
        record(text);
        activity.renderLauncher();
    }

    void checkHealth(boolean explicit, boolean serviceConnected) {
        if (closed) return;
        if (checkingHealth) {
            if (explicit && !reportHealth) {
                reportHealth = true;
                report("正在检查运行环境和内置素材…");
            }
            return;
        }
        checkingHealth = true;
        reportHealth = explicit;
        if (explicit) report("正在检查运行环境和内置素材…");
        int revision = serviceRevision;
        workers.execute(() -> {
            String assetStatus = inspectAsset();
            String health = serviceConnected ? probeLocalService() : "";
            post(() -> {
                checkingHealth = false;
                files = assetStatus;
                if (serviceRevision == revision) serviceHealth = health;
                if (reportHealth) report("健康检查完成 · " + files + " · " + service + serviceHealth);
                else activity.renderLauncher();
            });
        });
    }

    private String inspectAsset() {
        try (AssetFileDescriptor descriptor = assets.openFd(GAME_ASSET)) {
            long length = descriptor.getLength();
            if (length >= 0) return assetSize(length);
        } catch (IOException ignored) {
            // Compressed assets have no file descriptor. Check them through the asset stream.
        }
        try (InputStream input = assets.open(GAME_ASSET, AssetManager.ACCESS_STREAMING)) {
            try (ZipFile apk = new ZipFile(apkPath)) {
                ZipEntry entry = apk.getEntry("assets/" + GAME_ASSET);
                if (entry != null && entry.getSize() >= 0) return assetSize(entry.getSize());
            } catch (IOException ignored) { }
            return GAME_ASSET + " · 可读取，大小未知";
        } catch (FileNotFoundException error) {
            return GAME_ASSET + " · 缺失";
        } catch (IOException error) {
            return GAME_ASSET + " · 无法读取";
        }
    }

    private static String assetSize(long size) {
        return String.format(Locale.ROOT, "%s · %,d 字节", GAME_ASSET, size);
    }

    private static String probeLocalService() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(GameService.ORIGIN + "/healthz").openConnection(Proxy.NO_PROXY);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(750);
            connection.setReadTimeout(750);
            int code = connection.getResponseCode();
            return code == HttpURLConnection.HTTP_OK ? " · 健康检查通过" : " · 健康检查 HTTP " + code;
        } catch (IOException error) {
            return " · 健康检查未收到响应";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    void verify() {
        if (closed || verifying) return;
        verifying = true;
        verifyStatus = "正在打开内置 game.zip…";
        record(verifyStatus);
        activity.renderLauncher();
        workers.execute(this::verifyAsset);
    }

    private void verifyAsset() {
        final String actual;
        try (InputStream input = assets.open(GAME_ASSET, AssetManager.ACCESS_STREAMING)) {
            post(() -> verificationStage("正在读取 game.zip 并计算 SHA-256…"));
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[256 * 1024];
            for (int count; (count = input.read(buffer)) != -1;) {
                if (Thread.currentThread().isInterrupted()) return;
                digest.update(buffer, 0, count);
            }
            actual = hex(digest.digest());
        } catch (FileNotFoundException error) {
            post(() -> finishVerification("校验失败 · 内置 game.zip 缺失"));
            return;
        } catch (IOException | NoSuchAlgorithmException error) {
            post(() -> finishVerification("校验失败 · 无法读取或计算 game.zip 的 SHA-256"));
            return;
        }
        post(() -> verificationStage("正在比对构建时的 SHA-256…"));
        String expected = BuildInfo.PAYLOAD_SHA256;
        String result = expected.equals(actual) ? "校验通过 · SHA-256 " + actual
            : "校验失败 · SHA-256 不一致\n预期 " + expected + "\n实测 " + actual;
        post(() -> finishVerification(result));
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            result.append(Character.forDigit((value & 0xff) >>> 4, 16));
            result.append(Character.forDigit(value & 0x0f, 16));
        }
        return result.toString();
    }

    private void verificationStage(String stage) {
        verifyStatus = stage;
        record(stage);
        activity.renderLauncher();
    }

    private void finishVerification(String result) {
        verifying = false;
        verifyStatus = result;
        report(result);
    }

    void export() {
        StringBuilder text = new StringBuilder("卫戍协议：规程 · 安卓启动器诊断\n")
            .append("版本 ").append(BuildInfo.VERSION_NAME).append('\n')
            .append(environment).append('\n').append(files).append('\n')
            .append(service).append(serviceHealth).append('\n').append(verifyStatus).append("\n\n启动器日志\n");
        if (logs.isEmpty()) text.append("（无）\n");
        for (String log : logs) text.append(log).append('\n');
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, "安卓启动器诊断")
            .putExtra(Intent.EXTRA_TEXT, text.toString());
        try {
            activity.startActivity(Intent.createChooser(send, "分享启动器诊断"));
        } catch (ActivityNotFoundException error) {
            report("无法打开 Android 分享面板。");
        }
    }

    private void post(Runnable action) {
        activity.runOnUiThread(() -> {
            if (!closed && !activity.isFinishing() && !activity.isDestroyed()) action.run();
        });
    }

    void close() {
        closed = true;
        workers.shutdownNow();
    }
}
