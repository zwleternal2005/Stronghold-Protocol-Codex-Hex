package org.stronghold.hex.android;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import android.system.Os;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class GameService extends Service {
    private static final String TAG = "StrongholdGame";
    static final int PORT = 33947;
    static final String ORIGIN = "http://127.0.0.1:" + PORT;
    static final int CLOUD_PORT = 33948;
    static final String CLOUD_ORIGIN = "http://127.0.0.1:" + CLOUD_PORT;
    static final int SELECT_MODE = 2;
    static final int READY = 1;
    static final int ERROR = -1;
    static final int RUNTIME_ERROR = -2;
    static final int IDLE = 0;
    static final int LOCAL = 1;
    static final int CLOUD = 2;
    private final Handler main = new Handler(Looper.getMainLooper(), this::handleRequest);
    private final Messenger messenger = new Messenger(main);
    private final ExecutorService sessions = Executors.newSingleThreadExecutor();
    private final String controlToken = UUID.randomUUID().toString();
    private Messenger listener;
    private int mode = IDLE;
    private int generation;
    private int runtimePhase;
    private String status = "正在准备离线资源…";
    // Accessed only on the session executor, which serializes every mode change.
    private boolean closeCloudBeforeLocal;
    private native int runNode(String runtime, String profile, String port);

    @Override public IBinder onBind(Intent intent) { return messenger.getBinder(); }

    @Override public void onCreate() {
        super.onCreate();
        new Thread(this::startGame, "local-game").start();
    }

    private boolean handleRequest(Message message) {
        if (message.what != SELECT_MODE) return false;
        if (message.arg1 < IDLE || message.arg1 > CLOUD || message.replyTo == null) return true;
        listener = message.replyTo;
        mode = message.arg1;
        generation = message.arg2;
        if (runtimePhase == READY) selectSession();
        else if (mode != IDLE) publish(runtimePhase, status);
        return true;
    }

    private void updateRuntime(int code, String text) {
        main.post(() -> {
            runtimePhase = code;
            status = text;
            if (code == READY) selectSession();
            else publish(code, text);
        });
    }

    private void selectSession() {
        int selected = mode;
        int requested = generation;
        if (listener == null) return;
        if (selected == CLOUD) publish(0, "正在连接云服并核对本机游戏资源…");
        sessions.execute(() -> {
            try {
                String origin = ORIGIN;
                if (selected == CLOUD) {
                    closeCloudBeforeLocal = true;
                    requestCloud("POST");
                    origin = CLOUD_ORIGIN;
                } else if (closeCloudBeforeLocal) {
                    try {
                        requestCloud("DELETE");
                        closeCloudBeforeLocal = false;
                    } catch (IOException error) {
                        Log.w(TAG, "Unable to close cloud session", error);
                    }
                }
                if (selected != IDLE) completeSession(requested, READY, origin);
            } catch (IOException error) {
                Log.w(TAG, "Cloud session request failed", error);
                if (selected != IDLE) completeSession(requested, ERROR, error.getMessage());
            }
        });
    }

    private void completeSession(int requested, int code, String text) {
        main.post(() -> {
            if (generation == requested && runtimePhase == READY) publish(code, text);
        });
    }

    private void requestCloud(String method) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(ORIGIN + "/_android/session").openConnection(Proxy.NO_PROXY);
        try {
            connection.setRequestMethod(method);
            connection.setRequestProperty("x-sp-android-control", controlToken);
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(2000);
            connection.setReadTimeout(11000);
            int response = connection.getResponseCode();
            if (response == 200) return;
            try (InputStream input = response == 503 ? connection.getErrorStream() : null) {
                if (input != null) {
                    byte[] buffer = new byte[512];
                    ByteArrayOutputStream message = new ByteArrayOutputStream();
                    for (int count; message.size() < 2048 && (count = input.read(buffer)) != -1;) {
                        message.write(buffer, 0, count);
                    }
                    String detail = new String(message.toByteArray(), StandardCharsets.UTF_8).trim();
                    if (!detail.isEmpty()) throw new IOException(detail);
                }
            }
            throw new IOException("云服接入服务不可用，请重试。");
        } finally {
            connection.disconnect();
        }
    }

    private void publish(int code, String text) {
        if (listener == null || mode == IDLE) return;
        Message message = Message.obtain(null, code, mode, generation);
        Bundle data = new Bundle();
        data.putString("message", text);
        if (code == READY && selection != null) data.putString("runtimeKey", selection.runtime.getName());
        message.setData(data);
        try { listener.send(message); }
        catch (RemoteException error) { listener = null; }
    }

    private volatile AndroidContent runtimeContent;
    private volatile AndroidContent.Selection selection;
    private final java.util.concurrent.atomic.AtomicBoolean trialFinished = new java.util.concurrent.atomic.AtomicBoolean();
    private final Runnable trialTimeout = () -> {
        if (trialFinished.compareAndSet(false, true)) updateRuntime(RUNTIME_ERROR,
            "增量服务未能就绪，请重新进入游戏以恢复上一可用版本。");
    };

    private void startGame() {
        try {
            File home = getFilesDir();
            runtimeContent = new AndroidContent(this);
            selection = runtimeContent.select(text -> updateRuntime(0, text));
            File runtime = selection.runtime;
            if (!selection.notice.isEmpty()) {
                Log.w(TAG, selection.notice);
                updateRuntime(0, selection.notice);
            }
            if (selection.isTrial()) main.postDelayed(trialTimeout, 60000);
            File profile = new File(home, "profile");
            if (!profile.isDirectory() && !profile.mkdir()) throw new IOException("无法创建本机存档目录");
            updateRuntime(0, "正在启动本机服务…");
            System.loadLibrary("gamehost");
            Os.setenv("SP_ANDROID_CONTROL", controlToken, true);
            int exit = runNode(runtime.getPath(), profile.getPath(), Integer.toString(PORT));
            updateRuntime(RUNTIME_ERROR, "游戏服务已停止（" + exit + "）");
        } catch (Exception | LinkageError error) {
            Log.e(TAG, "不能启动本机服务", error);
            updateRuntime(RUNTIME_ERROR, "无法启动本机服务\n" + error.getMessage());
        }
    }

    @SuppressWarnings("unused") private void onNativeReady(String url) {
        if (!ORIGIN.equals(url) || (selection.isTrial() && !trialFinished.compareAndSet(false, true))) return;
        main.removeCallbacks(trialTimeout);
        try {
            runtimeContent.confirm(selection);
            updateRuntime(READY, url);
        } catch (IOException error) {
            Log.e(TAG, "Unable to confirm content update", error);
            updateRuntime(RUNTIME_ERROR, "无法确认增量更新，请重新进入游戏以恢复上一可用版本。");
        }
    }

    @Override public void onDestroy() {
        sessions.shutdownNow();
        super.onDestroy();
        android.os.Process.killProcess(android.os.Process.myPid());
    }
}
