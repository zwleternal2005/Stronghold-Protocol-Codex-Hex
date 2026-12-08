package org.stronghold.hex.android;

import android.content.Context;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Log;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.RandomAccessFile;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Locale;
import java.util.Properties;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Atomic state shared by the launcher and the separate game process. The profile is never part of it. */
final class AndroidContent {
    private static final String TAG = "StrongholdContent";
    private static final String CATALOG = ".base-files-v1";
    private static final String COMPLETE = ".complete";
    private static final String BASE = "base";
    private static final java.util.regex.Pattern VERSION = java.util.regex.Pattern.compile("[0-9A-Za-z.-]{1,64}");
    private final Context context;
    private final File home;
    private final File directory;
    private final File stateFile;

    interface Status { void update(String message); }
    private interface Operation<T> { T run() throws IOException; }

    AndroidContent(Context context) {
        this.context = context.getApplicationContext();
        File files = this.context.getFilesDir();
        try { home = files.getCanonicalFile(); }
        catch (IOException error) { throw new IllegalStateException("App files directory is unavailable", error); }
        directory = new File(home, "content-" + BuildInfo.PAYLOAD_SHA256);
        stateFile = new File(directory, "state");
    }

    private static synchronized <T> T locked(File home, Operation<T> operation) throws IOException {
        try (RandomAccessFile fd = new RandomAccessFile(new File(home, "android-content.lock"), "rw")) {
            try (FileLock lock = fd.getChannel().lock()) {
                return operation.run();
            }
        }
    }

    static final class Selection {
        final File runtime;
        private final Record trial;
        final String notice;
        Selection(File runtime, Record trial, String notice) {
            this.runtime = runtime;
            this.trial = trial;
            this.notice = notice;
        }
        boolean isTrial() { return trial != null; }
    }

    String displayVersion() {
        try {
            State state = readState();
            return state.active == null || !ready(runtime(state.active)) ? BuildInfo.VERSION_NAME : state.active.version;
        } catch (IOException error) {
            return BuildInfo.VERSION_NAME;
        }
    }

    long latestSequence() throws IOException { return readState().sequence; }

    String stagedVersion() {
        try {
            Record pending = readState().pending;
            return pending == null ? "" : pending.version;
        } catch (IOException error) { return ""; }
    }

    boolean hasStagedUpdate() { return !stagedVersion().isEmpty(); }

    Long failedSequence() throws IOException {
        long failed = readState().failed;
        return failed == 0 ? null : failed;
    }

    void stage(File archive, long sequence, String version, String baseSha, String targetSha,
            AndroidDelta.Interrupt interrupt, Status status) throws IOException {
        if (!BuildInfo.PAYLOAD_SHA256.equals(baseSha)) throw new IOException("增量包不适用于当前安卓安装包");
        locked(home, () -> {
            State state = readState();
            if (sequence <= state.sequence) throw new IOException("此内容版本已处理，请重新检查更新");
            interrupt.check();
            File base = prepareBase(interrupt, status);
            if (!directory.isDirectory() && !directory.mkdir()) throw new IOException("无法创建增量资源目录");
            File staging = new File(directory, "staging");
            removeTree(staging);
            if (!staging.mkdir()) throw new IOException("无法创建增量临时目录");
            Record record = new Record(sequence, version, targetSha);
            File target = runtime(record);
            boolean published = false;
            try {
                status.update("正在验证并应用游戏增量…");
                AndroidDelta.apply(archive, base, staging, baseSha, targetSha, interrupt);
                interrupt.check();
                if (!new File(staging, COMPLETE).createNewFile()) throw new IOException("无法标记完整增量资源");
                removeTree(target);
                if (!staging.renameTo(target)) throw new IOException("无法启用增量目录");
                Record replaced = state.pending;
                state.pending = record;
                state.sequence = sequence;
                state.failed = 0;
                try {
                    writeState(state);
                    published = true;
                } finally {
                    if (!published) cleanup(target);
                }
                if (replaced != null) cleanup(runtime(replaced)); // pending records are never running
            } finally {
                cleanup(staging);
            }
            return null;
        });
    }

    Selection select(Status status) throws IOException {
        return locked(home, () -> {
            File base = prepareBase(() -> {}, status);
            State state;
            String notice = "";
            try {
                state = readState();
            } catch (IOException error) {
                Log.e(TAG, "Invalid content state; using APK base", error);
                return new Selection(base, null, "增量状态无法读取，已使用内置资源。");
            }
            boolean changed = false;
            if (state.trial != null) {
                state.failed = state.trial.sequence;
                state.trial = null;
                changed = true;
                notice = "上次增量未能启动，已恢复到上一可用版本。";
            }
            if (state.active != null && !ready(runtime(state.active))) {
                if (state.active.sequence == state.sequence) state.failed = state.active.sequence;
                state.active = null;
                changed = true;
                notice = "已恢复到内置游戏资源。";
            }
            if (state.pending != null) {
                if (ready(runtime(state.pending))) {
                    state.trial = state.pending;
                } else {
                    state.failed = state.pending.sequence;
                    notice = "增量资源不完整，已保留上一可用版本。";
                }
                state.pending = null;
                changed = true;
            }
            if (changed) writeState(state);
            prune(state);
            if (state.trial != null) return new Selection(runtime(state.trial), state.trial, notice);
            return new Selection(state.active == null ? base : runtime(state.active), null, notice);
        });
    }

    void confirm(Selection selection) throws IOException {
        if (selection.trial == null) return;
        locked(home, () -> {
            State state = readState();
            if (state.trial == null || state.trial.sequence != selection.trial.sequence) return null;
            Record previous = state.active;
            state.active = state.trial;
            state.trial = null;
            state.failed = 0;
            writeState(state);
            if (previous != null) cleanup(runtime(previous));
            return null;
        });
    }

    private File runtime(Record record) { return new File(directory, "runtime-" + record.sequence + "-" + record.sha); }

    private static boolean ready(File dir) {
        return new File(dir, COMPLETE).isFile() && new File(dir, "android-start.mjs").isFile();
    }

    static BufferedReader openBaseCatalog(File base) throws IOException {
        return new BufferedReader(new InputStreamReader(new FileInputStream(new File(base, CATALOG)), StandardCharsets.US_ASCII));
    }

    private File prepareBase(AndroidDelta.Interrupt interrupt, Status status) throws IOException {
        File base = new File(home, "runtime-" + BuildInfo.PAYLOAD_ID);
        if (ready(base) && new File(base, CATALOG).isFile()) return base;
        File pending = new File(home, "runtime-pending");
        removeTree(pending);
        if (!pending.mkdir()) throw new IOException("无法创建运行目录");
        try {
            status.update("首次打开，正在解包离线素材…");
            Set<String> names = new HashSet<>();
            byte[] buffer = new byte[256 * 1024];
            try (ZipInputStream input = new ZipInputStream(new BufferedInputStream(context.getAssets().open("game.zip"), buffer.length));
                 BufferedWriter catalog = new BufferedWriter(new OutputStreamWriter(
                     new FileOutputStream(new File(pending, CATALOG)), StandardCharsets.US_ASCII))) {
                ZipEntry entry;
                while ((entry = input.getNextEntry()) != null) {
                    interrupt.check();
                    String name = entry.getName();
                    if (entry.isDirectory() || !AndroidDelta.safePath(name) || !names.add(name.toLowerCase(Locale.ROOT))
                            || names.size() > AndroidDelta.MAX_FILES) throw new IOException("内置资源路径无效");
                    File target = new File(pending, name);
                    File parent = target.getParentFile();
                    if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("无法创建素材目录");
                    try (FileOutputStream output = new FileOutputStream(target)) {
                        for (int len; (len = input.read(buffer)) != -1;) {
                            interrupt.check();
                            output.write(buffer, 0, len);
                        }
                    }
                    if (!target.setReadOnly()) throw new IOException("无法保护内置资源文件");
                    catalog.write(name);
                    catalog.newLine();
                    if (names.size() % 400 == 0) status.update("正在解包离线素材（" + names.size() + " 个文件）…");
                    input.closeEntry();
                }
            }
            if (!new File(pending, "android-start.mjs").isFile() || !new File(pending, COMPLETE).createNewFile()) {
                throw new IOException("离线素材包缺少入口");
            }
            interrupt.check();
            removeTree(base);
            if (!pending.renameTo(base)) throw new IOException("无法启用离线素材目录");
            return base;
        } finally {
            cleanup(pending);
        }
    }

    private State readState() throws IOException {
        State result = new State();
        Properties data = new Properties();
        try (FileInputStream input = new FileInputStream(stateFile)) {
            if (input.getChannel().size() > 4096) throw new IOException("增量状态过大");
            data.load(input);
            result.sequence = Long.parseLong(data.getProperty("sequence"));
            result.failed = Long.parseLong(data.getProperty("failed", "0"));
            result.active = Record.read(data.getProperty("active"), result.sequence);
            result.pending = Record.read(data.getProperty("pending"), result.sequence);
            result.trial = Record.read(data.getProperty("trial"), result.sequence);
            if (result.sequence <= 0 || result.failed < 0 || result.failed > result.sequence) throw new IOException("增量序号无效");
        } catch (java.io.FileNotFoundException missing) {
            if (stateFile.exists()) throw missing;
        } catch (IllegalArgumentException | NullPointerException error) {
            throw new IOException("增量状态格式无效", error);
        }
        return result;
    }

    private void writeState(State state) throws IOException {
        Properties data = new Properties();
        data.setProperty("sequence", Long.toString(state.sequence));
        data.setProperty("failed", Long.toString(state.failed));
        data.setProperty("active", Record.serialize(state.active));
        data.setProperty("pending", Record.serialize(state.pending));
        data.setProperty("trial", Record.serialize(state.trial));
        File next = new File(directory, "state.next");
        try (FileOutputStream stream = new FileOutputStream(next)) {
            data.store(stream, null);
            stream.getFD().sync();
        }
        try { Os.rename(next.getPath(), stateFile.getPath()); }
        catch (ErrnoException error) { throw new IOException("无法保存增量状态", error); }
    }

    private void prune(State state) {
        File[] files = directory.listFiles();
        if (files == null) return;
        for (File file : files) {
            if ((file.getName().matches("runtime-[0-9]+-[0-9a-f]{64}") || file.getName().equals("staging"))
                    && !matches(file, state.active) && !matches(file, state.trial) && !matches(file, state.pending)) cleanup(file);
        }
    }

    private boolean matches(File file, Record record) { return record != null && file.equals(runtime(record)); }

    private static final class State {
        long sequence;
        long failed;
        Record active;
        Record pending;
        Record trial;
    }

    private static final class Record {
        final long sequence;
        final String version;
        final String sha;
        Record(long sequence, String version, String sha) { this.sequence = sequence; this.version = version; this.sha = sha; }
        static Record read(String value, long max) throws IOException {
            if (value == null || value.equals(BASE)) return null;
            String[] parts = value.split(" ", -1);
            if (parts.length != 3 || !VERSION.matcher(parts[1]).matches() || !AndroidDelta.SHA.matcher(parts[2]).matches()) {
                throw new IOException("增量状态条目无效");
            }
            long sequence = Long.parseLong(parts[0]);
            if (sequence <= 0 || sequence > max) throw new IOException("增量状态序号无效");
            return new Record(sequence, parts[1], parts[2]);
        }
        static String serialize(Record value) {
            return value == null ? BASE : value.sequence + " " + value.version + " " + value.sha;
        }
    }

    private static void cleanup(File file) {
        try { removeTree(file); }
        catch (IOException error) { Log.w(TAG, "Unable to clean staging: " + file.getName(), error); }
    }

    private static void removeTree(File file) throws IOException {
        if (!file.exists()) return;
        if (file.isDirectory() && file.getCanonicalFile().equals(file.getAbsoluteFile())) {
            File[] children = file.listFiles();
            if (children == null) throw new IOException("无法读取旧运行目录");
            for (File child : children) removeTree(child);
        }
        if (!file.delete()) throw new IOException("无法清理旧运行目录");
    }
}
