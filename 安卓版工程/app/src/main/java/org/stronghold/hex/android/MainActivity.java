package org.stronghold.hex.android;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;
import org.json.JSONException;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final String LAUNCHER_ORIGIN = "https://appassets.androidplatform.net";
    private static final String LAUNCHER_URL = LAUNCHER_ORIGIN + "/launcher.html";
    private WebView launcher;
    private WebView web;
    private boolean launcherReady;
    private String gameStatus = "";
    private boolean gameFailed;
    private boolean tryingContent;
    private boolean bound;
    private Messenger gameService;
    private int mode = GameService.IDLE;
    private int generation;
    private volatile String gameOrigin = "";
    private UpdatePanel updates;
    private LauncherDiagnostics diagnostics;
    private OnBackInvokedCallback gameBackCallback;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Messenger replies = new Messenger(new Handler(Looper.getMainLooper(), this::onStatus));
    private final ServiceConnection service = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName component, IBinder binder) {
            if (!bound) return;
            gameService = new Messenger(binder);
            sendMode();
        }
        @Override public void onServiceDisconnected(ComponentName name) { onServiceLost(); }
        @Override public void onBindingDied(ComponentName name) { onServiceLost(); }
    };

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams attrs = getWindow().getAttributes();
            attrs.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_NEVER;
            getWindow().setAttributes(attrs);
        }
        AndroidUpdater updater = new AndroidUpdater(this, getIntent().getStringExtra("debugUpdateFeed"));
        updates = new UpdatePanel(this, updater);
        diagnostics = new LauncherDiagnostics(this);
        createViews();
        enterFullscreen();
        int savedMode = saved == null ? GameService.IDLE : saved.getInt("gameMode");
        if (savedMode == GameService.LOCAL || savedMode == GameService.CLOUD) startGame(savedMode);
        diagnostics.checkHealth(false, false);
        updates.checkInBackground();
    }

    private WebView createWebView(int background, boolean game) {
        WebView view = new WebView(this);
        view.setBackgroundColor(background);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(game);
        settings.setTextZoom(100);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false);
        return view;
    }

    private void createViews() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(242, 248, 245));
        if (Build.VERSION.SDK_INT >= 30) root.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.displayCutout() | WindowInsets.Type.systemBars());
            android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
            int bottom = Math.max(safe.bottom, ime.bottom);
            if (view.getPaddingLeft() != safe.left || view.getPaddingTop() != safe.top
                    || view.getPaddingRight() != safe.right || view.getPaddingBottom() != bottom) {
                view.setPadding(safe.left, safe.top, safe.right, bottom);
            }
            return WindowInsets.CONSUMED; // WebView measures the already-inset content box.
        });
        WebView.setWebContentsDebuggingEnabled(BuildInfo.DEBUG_WEBVIEW);
        web = createWebView(Color.rgb(12, 15, 14), true);
        web.addJavascriptInterface(new GameDeviceBridge(isLowRamGameDevice()), "AndroidGameDevice");
        web.setVisibility(View.GONE);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isLocal(url) || "blob".equals(url.getScheme())) return false;
                openFeedbackLink(request);
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return isLocal(request.getUrl()) ? null : blockedResponse();
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && isLocal(request.getUrl())) {
                    diagnostics.setService("游戏页面加载失败");
                    diagnostics.report("游戏页面加载失败（错误码 " + error.getErrorCode() + "）");
                    returnToLauncher("无法打开游戏，请重新选择游玩方式。\n" + error.getDescription());
                }
            }
        });
        launcher = createWebView(Color.rgb(242, 248, 245), false);
        root.addView(launcher, new FrameLayout.LayoutParams(-1, -1));
        launcher.addJavascriptInterface(new LauncherBridge(), "Launcher");
        launcher.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                openFeedbackLink(request);
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (!"GET".equals(request.getMethod())) return blockedResponse();
                String url = request.getUrl().toString();
                try {
                    if (request.isForMainFrame()) {
                        if (LAUNCHER_URL.equals(url)) {
                            return new WebResourceResponse("text/html", "UTF-8", getAssets().open("launcher.html"));
                        }
                    } else if (url.equals(LAUNCHER_ORIGIN + "/qq-penguin.png")) {
                        return new WebResourceResponse("image/png", null, getAssets().open("qq-penguin.png"));
                    } else if (url.equals(LAUNCHER_ORIGIN + "/support-wechat.jpg")) {
                        return new WebResourceResponse("image/jpeg", null, getAssets().open("support-wechat.jpg"));
                    } else if (url.equals(LAUNCHER_ORIGIN + "/support-alipay.jpg")) {
                        return new WebResourceResponse("image/jpeg", null, getAssets().open("support-alipay.jpg"));
                    }
                } catch (IOException ignored) { }
                return blockedResponse();
            }
        });
        setContentView(root);
        root.requestApplyInsets();
        launcher.loadUrl(LAUNCHER_URL);
    }

    private boolean isLowRamGameDevice() {
        ActivityManager manager = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
        if (manager == null) return false;
        if (manager.isLowRamDevice()) return true;
        ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memory);
        return memory.totalMem > 0 && memory.totalMem <= 3L * 1024 * 1024 * 1024;
    }

    public static final class GameDeviceBridge {
        private final boolean lowRam;
        GameDeviceBridge(boolean lowRam) { this.lowRam = lowRam; }
        @JavascriptInterface public boolean isLowRamDevice() { return lowRam; }
        @JavascriptInterface public boolean handlesInsets() { return Build.VERSION.SDK_INT >= 28; }
    }

    private static WebResourceResponse blockedResponse() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Offline", Collections.emptyMap(),
            new ByteArrayInputStream(new byte[0]));
    }

    private void openFeedbackLink(WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!request.isForMainFrame() || !request.hasGesture()
            || !url.toString().matches("https://qm\\.qq\\.com/q/[A-Za-z0-9]+")) return;
        try {
            Intent link = new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(link);
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "未找到能打开 QQ 群链接的应用", Toast.LENGTH_LONG).show();
        }
    }

    private boolean isLocal(Uri uri) {
        String origin = gameOrigin;
        return !origin.isEmpty() && origin.equals(uri.getScheme() + "://" + uri.getEncodedAuthority());
    }

    public final class LauncherBridge {
        @JavascriptInterface public void run(String command) {
            if (command == null) return;
            main.post(() -> {
                if (isFinishing() || isDestroyed() || !LAUNCHER_URL.equals(launcher.getUrl())) return;
                if (launcher.getVisibility() != View.VISIBLE && !"stop".equals(command)) return;
                switch (command) {
                    case "ready": launcherReady = true; renderLauncher(); break;
                    case "play": if (mode == GameService.IDLE) startGame(GameService.LOCAL); break;
                    case "cloud": if (mode == GameService.IDLE) startGame(GameService.CLOUD); break;
                    case "check": updates.checkInBackground(); break;
                    case "download": updates.download(); break;
                    case "cancel": updates.cancel(); break;
                    case "install": updates.install(); break;
                    case "health": diagnostics.checkHealth(true, gameService != null); break;
                    case "verify": diagnostics.verify(); break;
                    case "export": diagnostics.export(); break;
                    case "clear-log": diagnostics.clearLog(); break;
                    case "stop":
                        if (mode != GameService.IDLE) returnToLauncher("");
                        else diagnostics.report("没有待启动或正在运行的游戏会话。");
                        break;
                    default: break;
                }
            });
        }
    }

    void renderLauncher() {
        if (!launcherReady || launcher.getVisibility() != View.VISIBLE || isFinishing() || isDestroyed()) return;
        try {
            JSONObject state = new JSONObject();
            state.put("version", BuildInfo.VERSION_NAME);
            state.put("gameStatus", gameStatus);
            state.put("gameFailed", gameFailed);
            state.put("gameMode", mode == GameService.CLOUD ? "cloud" : mode == GameService.LOCAL ? "local" : "");
            updates.renderInto(state);
            diagnostics.renderInto(state);
            launcher.evaluateJavascript("window.renderLauncher(JSON.parse(" + JSONObject.quote(state.toString()) + "))", null);
        } catch (JSONException error) {
            throw new IllegalStateException("Cannot render launcher state", error);
        }
    }

    boolean canDownloadUpdate() { return mode == GameService.IDLE; }

    void disconnectForContentUpdate() {
        disconnect();
        diagnostics.setService("本机服务未连接");
    }

    private void startGame(int selected) {
        if (updates.busy()) {
            Toast.makeText(this, "请等待更新完成，或先取消更新。", Toast.LENGTH_SHORT).show();
            return;
        }
        tryingContent = updates.gameStarting();
        if (tryingContent) disconnect();
        mode = selected;
        generation++;
        if (Build.VERSION.SDK_INT >= 33) {
            gameBackCallback = () -> returnToLauncher("");
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, gameBackCallback);
        }
        diagnostics.setService("本机服务正在准备游戏会话");
        diagnostics.record(selected == GameService.CLOUD ? "选择加入云服" : "选择本地单人");
        showStatus("正在准备本机游戏资源…", false);
        if (bound) sendMode();
        else connect();
    }

    private void sendMode() {
        if (gameService == null) return;
        Message select = Message.obtain(null, GameService.SELECT_MODE, mode, generation);
        select.replyTo = replies;
        try { gameService.send(select); }
        catch (RemoteException error) { onServiceLost(); }
    }

    private void onServiceLost() {
        if (!bound) return;
        disconnect();
        diagnostics.setService("本机服务已中断");
        diagnostics.report("本机服务已中断");
        if (mode != GameService.IDLE) returnToLauncher("本机服务已中断，请重新选择游玩方式。");
    }

    private void returnToLauncher(String failure) {
        boolean wasPlaying = !gameOrigin.isEmpty();
        clearGameBackCallback();
        mode = GameService.IDLE;
        generation++;
        gameOrigin = "";
        web.stopLoading();
        web.loadUrl("about:blank");
        boolean attemptedUpdate = tryingContent;
        tryingContent = false;
        if (attemptedUpdate && !wasPlaying) disconnect();
        if (failure.isEmpty()) {
            diagnostics.setService(gameService == null ? "本机服务未连接" : "本机服务已连接，游戏会话已退出");
            diagnostics.report(wasPlaying ? "已退出游戏会话。" : "已取消启动游戏会话。");
        }
        showStatus(failure, !failure.isEmpty());
        sendMode();
        if (attemptedUpdate) updates.gameEnded();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt("gameMode", mode);
    }

    private void clearGameBackCallback() {
        if (Build.VERSION.SDK_INT >= 33 && gameBackCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(gameBackCallback);
            gameBackCallback = null;
        }
    }

    @Override public void onBackPressed() {
        if (mode != GameService.IDLE) {
            returnToLauncher("");
        } else if (launcherReady) {
            launcher.evaluateJavascript("window.closeSupport()", closed -> {
                if (!"true".equals(closed) && !isFinishing() && !isDestroyed()) super.onBackPressed();
            });
        } else {
            super.onBackPressed();
        }
    }

    private void showStatus(String text, boolean failed) {
        launcher.setVisibility(View.VISIBLE);
        web.setVisibility(View.GONE);
        gameStatus = text;
        gameFailed = failed;
        if (!failed) diagnostics.recordStatus(text);
        renderLauncher();
    }

    private boolean onStatus(Message message) {
        if (!bound || isFinishing() || isDestroyed() || mode == GameService.IDLE
            || message.arg1 != mode || message.arg2 != generation) return true;
        String text = message.getData().getString("message", "");
        String expectedOrigin = mode == GameService.CLOUD ? GameService.CLOUD_ORIGIN : GameService.ORIGIN;
        if (message.what == GameService.READY && expectedOrigin.equals(text)) {
            diagnostics.setService(mode == GameService.CLOUD ? "云服会话运行中" : "本地单人服务运行中");
            diagnostics.record(mode == GameService.CLOUD ? "云服会话已就绪" : "本地单人会话已就绪");
            String runtimeKey = message.getData().getString("runtimeKey", "");
            if (!runtimeKey.equals(getPreferences(MODE_PRIVATE).getString("webRuntimeKey", ""))) {
                web.clearCache(true); // Keep DOM storage and the immutable service-worker asset cache.
                getPreferences(MODE_PRIVATE).edit().putString("webRuntimeKey", runtimeKey).apply();
            }
            gameOrigin = expectedOrigin;
            launcher.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
            web.loadUrl(expectedOrigin + "/");
        } else if (message.what == GameService.RUNTIME_ERROR) {
            disconnect();
            diagnostics.setService("本机服务运行失败");
            diagnostics.report("本机服务运行失败");
            returnToLauncher(text);
        } else if (message.what == GameService.ERROR) {
            diagnostics.setService("云服会话启动失败");
            diagnostics.report("云服会话启动失败");
            returnToLauncher("无法连接云服，仍可本地游玩。\n" + text);
        } else if (message.what == 0) {
            showStatus(text, false);
        }
        return true;
    }

    private void connect() {
        if (isFinishing() || isDestroyed() || bound) return;
        bound = bindService(new Intent(this, GameService.class), service, BIND_AUTO_CREATE);
        if (!bound) {
            diagnostics.setService("本机服务绑定失败");
            diagnostics.report("本机服务绑定失败");
            returnToLauncher("无法启动本机服务，请重试。");
        }
    }

    private void disconnect() {
        if (!bound) return;
        bound = false;
        gameService = null;
        unbindService(service);
    }

    private void enterFullscreen() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controls = getWindow().getInsetsController();
            if (controls != null) {
                controls.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controls.hide(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
        }
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) enterFullscreen();
    }

    @Override public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        enterFullscreen();
    }

    @Override protected void onResume() {
        super.onResume();
        if (updates != null) updates.onResume();
    }

    private static void destroyView(WebView view) {
        view.stopLoading();
        ((ViewGroup) view.getParent()).removeView(view);
        view.destroy();
    }

    @Override protected void onDestroy() {
        clearGameBackCallback();
        if (updates != null) updates.close();
        if (diagnostics != null) diagnostics.close();
        main.removeCallbacksAndMessages(null);
        disconnect();
        launcher.removeJavascriptInterface("Launcher");
        destroyView(launcher);
        destroyView(web);
        super.onDestroy();
    }
}
