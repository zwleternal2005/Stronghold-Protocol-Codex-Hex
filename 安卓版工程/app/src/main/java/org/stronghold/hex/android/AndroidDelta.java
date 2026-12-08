package org.stronghold.hex.android;

import android.system.ErrnoException;
import android.system.Os;
import android.util.JsonReader;
import android.util.JsonToken;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Applies a signed, cumulative delta against the embedded read-only base, never against a live game. */
final class AndroidDelta {
    static final int MAX_FILES = 65_000;
    static final long MAX_FILE_BYTES = 4L * 1024 * 1024 * 1024;
    static final long MAX_MANIFEST_BYTES = 4L * 1024 * 1024;
    private static final long SPACE_RESERVE = 16L * 1024 * 1024;
    private static final Pattern ROOT = Pattern.compile("(?:server|shared|data|schemas|public|packs|launcher|node_modules)/.*");
    private static final Pattern ROOT_FILE = Pattern.compile("LICENSE|NOTICE\\.md|THIRD-PARTY-NOTICES\\.md|android-start\\.mjs|package\\.json");
    private static final Pattern TOOL = Pattern.compile("tools/assets/(?:anim-roles|atlas|cache|env-proxy|network|official-tables|skel|sources)\\.mjs");
    private static final Pattern PRIVATE = Pattern.compile("^(?:\\.|__pycache__$|secrets?(?:[._-]|$)|credentials?(?:[._-]|$)|private(?:[._-]|$)|profile(?:[._-]|$)|local-doctor(?:[._-]|$)|logs?$|sessions?$|records?$)|(?:~|\\.(?:log|tmp|bak|old|orig|pem|key|pfx|p12|sqlite3?|db))$", Pattern.CASE_INSENSITIVE);
    private static final Pattern DEVICE = Pattern.compile("(?:con|prn|aux|nul|conin\\$|conout\\$|com[1-9]|lpt[1-9]) *(?:\\..*)?", Pattern.CASE_INSENSITIVE);
    static final Pattern SHA = Pattern.compile("[0-9a-f]{64}");

    interface Interrupt { void check() throws IOException; }

    static boolean safePath(String path) {
        if (path == null || path.length() > 1024 || !ROOT.matcher(path).matches()
                && !ROOT_FILE.matcher(path).matches() && !TOOL.matcher(path).matches()) return false;
        for (String part : path.split("/", -1)) {
            if (part.isEmpty() || part.length() > 255 || part.equals("-") || part.endsWith(" ")
                    || part.endsWith(".") || PRIVATE.matcher(part).find() || DEVICE.matcher(part).matches()) return false;
            for (int i = 0; i < part.length(); i++) {
                char c = part.charAt(i);
                if (c < 32 || c > 126 || "<>:\"\\|?*".indexOf(c) >= 0) return false;
            }
        }
        return true;
    }

    static void apply(File archive, File base, File stage, String baseSha, String targetSha,
            Interrupt interrupt) throws IOException {
        try (ZipFile zip = new ZipFile(archive)) {
            ZipEntry metadata = zip.getEntry("delta.json");
            if (metadata == null || metadata.getSize() < 1 || metadata.getSize() > MAX_MANIFEST_BYTES) {
                throw new IOException("增量清单缺失或大小无效");
            }
            Delta delta;
            try (InputStream input = zip.getInputStream(metadata)) {
                // The actual stream is bounded independently of the central-directory size.
                byte[] bytes = new byte[(int) metadata.getSize()];
                int at = 0;
                while (at < bytes.length) {
                    int n = input.read(bytes, at, bytes.length - at);
                    if (n <= 0) throw new IOException("增量清单长度不符");
                    at += n;
                }
                if (input.read() != -1) throw new IOException("增量清单长度不符");
                delta = readManifest(bytes, baseSha, targetSha);
            }
            if (zip.size() != delta.files.size() + 1) throw new IOException("增量包文件数量不符");
            if (stage.getUsableSpace() < delta.bytes + SPACE_RESERVE) throw new NoSpace();
            Set<String> seen = new HashSet<>();
            java.util.Enumeration<? extends ZipEntry> entries = zip.entries();
            byte[] buffer = new byte[128 * 1024];
            while (entries.hasMoreElements()) {
                interrupt.check();
                ZipEntry entry = entries.nextElement();
                String path = entry.getName();
                if (entry.isDirectory() || !seen.add(path)) throw new IOException("增量包存在重复或无效文件");
                if (path.equals("delta.json")) continue;
                Item item = delta.files.get(path);
                if (item == null || item.size != entry.getSize()) throw new IOException("增量文件与清单不符");
                File output = new File(stage, path);
                ensureParent(output);
                MessageDigest digest = sha256();
                long bytes = 0;
                try (InputStream input = zip.getInputStream(entry); FileOutputStream stream = new FileOutputStream(output)) {
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        interrupt.check();
                        if (count > item.size - bytes) throw new IOException("增量文件大小不符");
                        stream.write(buffer, 0, count);
                        digest.update(buffer, 0, count);
                        bytes += count;
                    }
                    if (bytes != item.size || !MessageDigest.isEqual(digest.digest(), decode(item.sha))) {
                        throw new IOException("增量文件校验失败");
                    }
                    stream.getFD().sync();
                }
                if (!output.setReadOnly()) throw new IOException("无法保护游戏资源文件");
            }
            Set<String> remainingDeletes = new HashSet<>(delta.deletes);
            Paths paths = new Paths();
            for (String path : delta.files.keySet()) paths.file(path);
            try (BufferedReader catalog = AndroidContent.openBaseCatalog(base)) {
                for (String path; (path = catalog.readLine()) != null;) {
                    interrupt.check();
                    if (!safePath(path)) throw new IOException("内置资源目录无效");
                    if (remainingDeletes.remove(path) || delta.files.containsKey(path)) continue;
                    paths.file(path);
                    File source = new File(base, path);
                    File target = new File(stage, path);
                    if (!source.isFile() || !source.getAbsoluteFile().equals(source.getCanonicalFile())) {
                        throw new IOException("内置资源缺失，请先修复离线资源");
                    }
                    ensureParent(target);
                    try {
                        // Same app-private filesystem. Do not copy gigabytes of unchanged assets.
                        Os.link(source.getPath(), target.getPath());
                    } catch (ErrnoException error) {
                        throw new IOException("无法复用内置资源", error);
                    }
                }
            }
            if (!remainingDeletes.isEmpty() || !new File(stage, "android-start.mjs").isFile()) {
                throw new IOException("增量包的基础资源不匹配或缺少游戏入口");
            }
        }
    }

    private static void ensureParent(File file) throws IOException {
        File dir = file.getParentFile();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建增量资源目录");
    }

    private static Delta readManifest(byte[] bytes, String baseSha, String targetSha) throws IOException {
        Delta delta = new Delta();
        try (JsonReader json = new JsonReader(new InputStreamReader(new java.io.ByteArrayInputStream(bytes),
                StandardCharsets.UTF_8.newDecoder()))) {
            Set<String> fields = new HashSet<>();
            json.beginObject();
            while (json.hasNext()) {
                String field = json.nextName();
                if (!fields.add(field)) throw new IOException("增量清单字段重复");
                switch (field) {
                    case "schema": if (AndroidUpdater.readInteger(json) != 1) throw new IOException("增量格式不兼容"); break;
                    case "baseSha256": if (!baseSha.equals(AndroidUpdater.readString(json))) throw new IOException("增量基线不匹配"); break;
                    case "targetSha256": if (!targetSha.equals(AndroidUpdater.readString(json))) throw new IOException("增量目标不匹配"); break;
                    case "files": readFiles(json, delta); break;
                    case "delete": readDeletes(json, delta); break;
                    default: throw new IOException("增量清单字段无效");
                }
            }
            json.endObject();
            if (fields.size() != 5 || json.peek() != JsonToken.END_DOCUMENT || delta.files.size() + delta.deletes.size() > MAX_FILES) {
                throw new IOException("增量清单不完整");
            }
            Paths paths = new Paths();
            for (String path : delta.files.keySet()) paths.file(path);
            for (String path : delta.deletes) paths.file(path);
        } catch (IllegalStateException | IllegalArgumentException | ArithmeticException error) {
            throw new IOException("增量清单格式无效", error);
        }
        return delta;
    }

    private static void readFiles(JsonReader json, Delta delta) throws IOException {
        json.beginArray();
        String previous = "";
        while (json.hasNext()) {
            json.beginObject();
            Set<String> fields = new HashSet<>();
            String path = null;
            String sha = "";
            long size = -1;
            while (json.hasNext()) {
                String field = json.nextName();
                if (!fields.add(field)) throw new IOException("增量文件字段重复");
                switch (field) {
                    case "path": path = AndroidUpdater.readString(json); break;
                    case "sha256": sha = AndroidUpdater.readString(json); break;
                    case "size": size = AndroidUpdater.readInteger(json); break;
                    default: throw new IOException("增量文件字段无效");
                }
            }
            json.endObject();
            if (!safePath(path) || previous.compareTo(path) >= 0 || !SHA.matcher(sha).matches()
                    || size < 0 || size > MAX_FILE_BYTES - delta.bytes || delta.files.size() >= MAX_FILES) {
                throw new IOException("增量文件路径或大小无效");
            }
            previous = path;
            delta.files.put(path, new Item(size, sha));
            delta.bytes += size;
        }
        json.endArray();
    }

    private static void readDeletes(JsonReader json, Delta delta) throws IOException {
        json.beginArray();
        String previous = "";
        while (json.hasNext()) {
            String path = AndroidUpdater.readString(json);
            if (!safePath(path) || previous.compareTo(path) >= 0 || delta.deletes.size() >= MAX_FILES) {
                throw new IOException("增量删除路径无效");
            }
            previous = path;
            delta.deletes.add(path);
        }
        json.endArray();
    }

    private static final class Paths {
        final Map<String, String> entries = new HashMap<>();
        int files;

        void file(String path) throws IOException {
            if (++files > MAX_FILES) throw new IOException("资源文件数量超出限制");
            String key = path.toLowerCase(Locale.ROOT);
            if (entries.putIfAbsent(key, path + "/") != null) throw new IOException("资源路径冲突");
            for (int i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
                String dir = path.substring(0, i);
                String existing = entries.putIfAbsent(key.substring(0, i), dir);
                if (existing != null && !existing.equals(dir)) throw new IOException("资源目录冲突");
            }
        }
    }

    private static final class Delta {
        final Map<String, Item> files = new HashMap<>();
        final Set<String> deletes = new HashSet<>();
        long bytes;
    }

    private static final class Item {
        final long size;
        final String sha;
        Item(long size, String sha) { this.size = size; this.sha = sha; }
    }

    static final class NoSpace extends IOException {
        NoSpace() { super("可用存储空间不足，无法应用增量更新"); }
    }

    private static MessageDigest sha256() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException error) { throw new IllegalStateException(error); }
    }

    private static byte[] decode(String sha) {
        byte[] bytes = new byte[32];
        for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) Integer.parseInt(sha.substring(i * 2, i * 2 + 2), 16);
        return bytes;
    }
}
