#!/usr/bin/env python3
"""Host smoke: python -B test/android-content-runtime.test.py --gson PATH_TO_GSON_JAR.

Uses actual AndroidContent/AndroidDelta and JDK filesystem operations. Android
SDK Context, Log, Os and JsonReader are adapted for the host; not a device test.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile


PROJECT = Path(__file__).resolve().parents[1]
APP = PROJECT / "app/src/main/java/org/stronghold/hex/android"
PKG = "org.stronghold.hex.android"

CONTEXT = '''package android.content;
import java.io.*;
public class Context {
    private final File home, base;
    public Context(File home, File base) { this.home = home; this.base = base; }
    public Context getApplicationContext() { return this; }
    public File getFilesDir() { return home; }
    public Context getAssets() { return this; }
    public InputStream open(String name) throws IOException {
        if (!name.equals("game.zip")) throw new IOException("Unexpected asset");
        return new FileInputStream(base);
    }
}
'''
OS = '''package android.system;
import java.io.IOException;
import java.nio.file.*;
public final class Os {
    public static void link(String from, String to) throws ErrnoException {
        try { Files.createLink(Path.of(to), Path.of(from)); }
        catch (IOException error) { throw new ErrnoException(error); }
    }
    public static void rename(String from, String to) throws ErrnoException {
        try { Files.move(Path.of(from), Path.of(to), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING); }
        catch (IOException error) { throw new ErrnoException(error); }
    }
}
'''
RUNNER = '''package org.stronghold.hex.android;
import android.content.Context;
import java.io.*;
import java.nio.file.*;

public final class RuntimeTest {
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }
    private static String read(File root, String file) throws IOException { return Files.readString(root.toPath().resolve(file)); }
    private static boolean exists(File root, String file) { return root.toPath().resolve(file).toFile().exists(); }
    private static void stage(AndroidContent content, String file, long version) throws IOException {
        content.stage(new File(file), version, "v" + version, BuildInfo.PAYLOAD_SHA256,
              version == 7 ? "7".repeat(64) : "9".repeat(64), () -> {}, status -> {});
    }
    public static void main(String[] args) throws Exception {
        File home = new File(args[0]);
        Context context = new Context(home, new File(args[1]));
        AndroidContent content = new AndroidContent(context);
        File profile = new File(home, "profile.json");
        Files.writeString(profile.toPath(), "sentinel");
        File base = content.select(s -> {}).runtime;
        check(read(base, "public/game.js").equals("base"), "initial base content");
        stage(content, args[2], 7);
        check(content.hasStagedUpdate() && content.displayVersion().equals("v0"), "stage is not yet active");
        AndroidContent.Selection trial = new AndroidContent(context).select(s -> {});
        check(trial.isTrial(), "first boot must be a trial");
        check(read(trial.runtime, "public/game.js").equals("version7"), "changed data");
        check(!exists(trial.runtime, "public/old.js"), "deleted data");
        check(Files.isSameFile(trial.runtime.toPath().resolve("public/stable.js"), base.toPath().resolve("public/stable.js")), "same inode for unchanged data");
        content.confirm(trial);
        check(content.displayVersion().equals("v7"), "confirmed after readiness");
        try {
            stage(content, args[4], 8);
            throw new AssertionError("incorrect file digest accepted");
        } catch (IOException expected) {
            check("增量文件校验失败".equals(expected.getMessage()), "delta failed for its byte-level digest");
            check(content.latestSequence() == 7 && !content.hasStagedUpdate(), "invalid delta did not advance state");
        }
        stage(content, args[3], 9);
        AndroidContent.Selection unconfirmed = content.select(s -> {});
        check(unconfirmed.isTrial(), "second release starts trial");
        check(read(unconfirmed.runtime, "public/game.js").equals("base"), "skipped release applied to APK base, not previous delta");
        check(exists(unconfirmed.runtime, "public/old.js"), "previous release deletion does not carry forward");
        AndroidContent restarted = new AndroidContent(context);
        check(restarted.select(s -> {}).runtime.equals(trial.runtime), "unconfirmed startup falls back to last usable runtime");
        check(restarted.failedSequence() == 9 && restarted.latestSequence() == 9, "failed release remembered without rollback of sequence");
        check(Files.readString(profile.toPath()).equals("sentinel"), "profile untouched");
        System.out.println("Android runtime host smoke passed: staged, confirmed, corrupt rejected, cumulative trial rolled back");
    }
}
'''


def write_source(root, name, source):
    path = root / (name.replace(".", "/") + ".java")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source, encoding="utf-8")
    return path


def make_zip(path, files):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as out:
        for name, data in files.items():
            out.writestr(name, data)


def make_delta(path, base_sha, version, path_change, data, *, corrupt=False):
    manifest = {"schema": 1, "baseSha256": base_sha, "targetSha256": str(7 if version == 7 else 9) * 64,
                "files": [{"path": path_change, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}],
                "delete": ["public/old.js"] if version == 7 else []}
    make_zip(path, {"delta.json": json.dumps(manifest), path_change: b"x" * len(data) if corrupt else data})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gson", type=Path, required=True, help="path to an official Gson 2.11.0 JAR from Maven Central")
    parser.add_argument("--jdk", type=Path)
    args = parser.parse_args()
    gson = args.gson.resolve(strict=True)
    jdk = args.jdk or next(iter((PROJECT.parent / ".tmp-upstream/android-toolchain/jdk").glob("jdk-*")), None)
    javac = str(jdk / "bin/javac") if jdk else "javac"
    java = str(jdk / "bin/java") if jdk else "java"
    with tempfile.TemporaryDirectory(prefix="android-runtime-host-") as path:
        tmp = Path(path)
        base = tmp / "game.zip"
        make_zip(base, {"android-start.mjs": b"export {};", "public/game.js": b"base",
                        "public/stable.js": b"stable", "public/old.js": b"old"})
        digest = hashlib.sha256(base.read_bytes()).hexdigest()
        seven, nine, corrupt = (tmp / name for name in ("seven.zip", "nine.zip", "corrupt.zip"))
        make_delta(seven, digest, 7, "public/game.js", b"version7")
        make_delta(nine, digest, 9, "public/new.js", b"version9")
        make_delta(corrupt, digest, 8, "public/game.js", b"version8", corrupt=True)
        sources = {
            "android.content.Context": CONTEXT,
            "android.system.Os": OS,
            "android.system.ErrnoException": "package android.system; public class ErrnoException extends Exception { public ErrnoException(Throwable cause) { super(cause); } }",
            "android.util.Log": "package android.util; public class Log { public static void e(String tag, String msg, Throwable t) {} public static void w(String tag, String msg, Throwable t) {} }",
            # Gson's JsonReader and JsonToken use the same interface on this path.
            PKG + ".BuildInfo": f'package {PKG}; final class BuildInfo {{ static final String PAYLOAD_ID = "fixture", PAYLOAD_SHA256 = "{digest}", VERSION_NAME = "v0"; }}',
            PKG + ".RuntimeTest": RUNNER,
        }
        delta = (APP / "AndroidDelta.java").read_text(encoding="utf-8").replace("import android.util.Json", "import com.google.gson.stream.Json")
        sources[PKG + ".AndroidDelta"] = delta
        updater = (APP / "AndroidUpdater.java").read_text(encoding="utf-8")
        methods = "\n".join(re.findall(r"    static (?:long readInteger|String readString)\(JsonReader json\) throws IOException \{.*?\n    }", updater, re.S))
        if methods.count("static ") != 2:
            raise RuntimeError("The AndroidUpdater JSON helpers moved")
        sources[PKG + ".AndroidUpdater"] = f"package {PKG}; import com.google.gson.stream.*; import java.io.*; import java.math.*; final class AndroidUpdater {{\n{methods}\n}}"
        files = [write_source(tmp, name, value) for name, value in sources.items()]
        classes, home = tmp / "classes", tmp / "home"
        home.mkdir()
        subprocess.run([javac, "-encoding", "UTF-8", "-cp", str(gson), "-d", str(classes),
                        *map(str, files), str(APP / "AndroidContent.java")], check=True, timeout=15)
        subprocess.run([java, "-cp", os.pathsep.join((str(classes), str(gson))), PKG + ".RuntimeTest",
                        *map(str, (home, base, seven, nine, corrupt))], check=True, timeout=15)


if __name__ == "__main__":
    main()
