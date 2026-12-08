package org.stronghold.hex.android;

import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

final class UpdatePanel {
    private final MainActivity activity;
    private final AndroidUpdater updater;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private AndroidUpdater.CheckResult checked;
    private AndroidUpdater.DownloadResult downloaded;
    private AndroidUpdater.Cancellation cancellation;
    private boolean checking;
    private boolean cancelling;
    private boolean closed;
    private boolean openedInstallSettings;
    private long bytes;
    private long total;

    UpdatePanel(MainActivity activity, AndroidUpdater updater) {
        this.activity = activity;
        this.updater = updater;
    }

    void checkInBackground() {
        if (checking || cancellation != null || closed) return;
        checking = true;
        checked = null;
        downloaded = null;
        activity.renderLauncher();
        worker.execute(() -> {
            AndroidUpdater.CheckResult result = updater.checkForUpdate();
            activity.runOnUiThread(() -> {
                if (closed) return;
                checking = false;
                checked = result;
                activity.renderLauncher();
            });
        });
    }

    void download() {
        if (closed || checking || busy() || !hasUpdate() || readyToInstall() || !activity.canDownloadUpdate()) return;
        AndroidUpdater.CheckResult update = checked;
        if (update.incremental()) activity.disconnectForContentUpdate();
        AndroidUpdater.Cancellation current = new AndroidUpdater.Cancellation();
        cancellation = current;
        cancelling = false;
        downloaded = null;
        bytes = 0;
        total = update.size();
        activity.renderLauncher();
        worker.execute(() -> {
            AndroidUpdater.ProgressListener progress = (count, size) -> {
                activity.runOnUiThread(() -> {
                    if (closed || cancellation != current) return;
                    bytes = count;
                    total = size;
                    if (!cancelling) activity.renderLauncher();
                });
            };
            AndroidUpdater.DownloadResult result = update.incremental()
                ? updater.downloadContent(update.content, current, progress)
                : updater.download(update.release, current, progress);
            activity.runOnUiThread(() -> {
                if (closed) return;
                cancellation = null;
                cancelling = false;
                downloaded = result;
                activity.renderLauncher();
            });
        });
    }

    void cancel() {
        if (cancellation == null || cancelling) return;
        cancelling = true;
        cancellation.cancel();
        activity.renderLauncher();
    }

    private boolean hasUpdate() {
        return checked != null && checked.status == AndroidUpdater.Status.UPDATE_AVAILABLE;
    }

    private boolean readyToInstall() {
        return downloaded != null && downloaded.status == AndroidUpdater.Status.READY_TO_INSTALL;
    }

    boolean busy() { return cancellation != null; }

    boolean gameStarting() {
        if (!updater.hasStagedContent()) return false;
        checked = null;
        downloaded = null;
        return true;
    }

    void gameEnded() { checkInBackground(); }

    void renderInto(JSONObject state) throws JSONException {
        String phase = "idle";
        String text = "";
        boolean incremental = hasUpdate() && checked.incremental();
        String stagedVersion = busy() ? "" : updater.stagedContentVersion();
        boolean staged = !stagedVersion.isEmpty();
        boolean showOffer = hasUpdate() && (downloaded == null || downloaded.status != AndroidUpdater.Status.CONTENT_STAGED || staged);
        if (busy()) {
            phase = cancelling ? "cancelling" : bytes >= total ? "verifying" : "downloading";
            text = cancelling ? "正在取消更新…" : bytes >= total
                ? (incremental ? "正在验证并应用增量，完成后可进入游戏。" : "正在验证安装包…")
                : (incremental ? "正在下载游戏增量…" : "正在下载安装包…");
        } else if (staged) {
            phase = "staged";
            text = "增量更新已就绪，下次进入游戏时启用，无需重装 APK。";
        } else if (checking) {
            phase = "checking";
            text = "正在检查安卓更新…";
        } else if (readyToInstall()) {
            phase = "ready";
            text = "安装包已验证。请在 Android 安装界面确认，离线存档会保留。";
        } else if (showOffer) {
            phase = downloaded == null ? "available" : "error";
            text = downloaded == null ? checked.message : downloaded.message;
        } else if (checked != null && checked.status != AndroidUpdater.Status.CONTENT_STAGED) {
            switch (checked.status) {
                case UP_TO_DATE: phase = "up-to-date"; break;
                case NETWORK_ERROR:
                case VERIFICATION_FAILED:
                case INVALID_FEED: phase = "error"; break;
                default: phase = "unavailable";
            }
            text = checked.message;
        }
        state.put("phase", phase);
        state.put("message", text);
        state.put("incremental", incremental || staged);
        state.put("version", updater.contentVersion());
        state.put("latestVersion", staged ? stagedVersion : showOffer ? checked.version() : "");
        state.put("notes", showOffer ? checked.notes() : "");
        state.put("total", showOffer ? checked.size() : 0);
        state.put("bytes", busy() || readyToInstall() || staged ? bytes : 0);
    }

    void install() {
        if (readyToInstall()) requestInstall(downloaded.apk);
    }

    private void requestInstall(File apk) {
        try {
            if (!updater.canRequestPackageInstalls()) {
                new AlertDialog.Builder(activity).setTitle("授权安装更新")
                    .setMessage("请在 Android 设置中允许此应用安装更新，返回后继续。")
                    .setNegativeButton("取消", null)
                    .setPositiveButton("打开设置", (dialog, button) -> openInstallSettings())
                    .show();
                return;
            }
            activity.startActivity(updater.installIntent(apk));
        } catch (ActivityNotFoundException | IllegalArgumentException | SecurityException error) {
            new AlertDialog.Builder(activity).setMessage("无法打开安装界面。请重新检查并下载更新。")
                .setPositiveButton("确定", null).show();
        }
    }

    private void openInstallSettings() {
        try {
            activity.startActivity(updater.unknownSourcesSettingsIntent());
            openedInstallSettings = true;
        } catch (ActivityNotFoundException | SecurityException error) {
            new AlertDialog.Builder(activity).setMessage("无法打开系统安装设置。")
                .setPositiveButton("确定", null).show();
        }
    }

    void onResume() {
        if (!openedInstallSettings) return;
        openedInstallSettings = false;
        if (readyToInstall() && updater.canRequestPackageInstalls()) install();
    }

    void close() {
        closed = true;
        if (cancellation != null) cancellation.cancel();
        worker.shutdownNow();
    }
}
