#!/usr/bin/env python3
"""Run with Python 3.10+ and Node.js: python -B test/android-content-update.test.py."""

import base64
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import io
import json
from pathlib import Path
import os
import shutil
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile
import zlib


TOOL = Path(__file__).resolve().parents[1] / "tools" / "android-content-update.py"
NODE = os.environ.get("SP_ANDROID_TEST_NODE") or shutil.which("node")
URL = "https://github.com/zwleternal2005/Stronghold-Protocol-Codex-Hex/releases/download/android-v0.2.6/content-0.2.6.zip"
SENTINEL = b"export {}\n"
GENERATE = """
const {generateKeyPairSync} = require('node:crypto');
const {writeFileSync} = require('node:fs');
const {publicKey, privateKey} = generateKeyPairSync('rsa', {
  modulusLength: 3072,
  publicKeyEncoding: {type: 'spki', format: 'pem'},
  privateKeyEncoding: {type: 'pkcs8', format: 'pem'}
});
writeFileSync(process.argv[1], privateKey, {flag: 'wx', mode: 0o600});
writeFileSync(process.argv[2], publicKey, {flag: 'wx'});
"""
VERIFY = """
const {createPublicKey, verify} = require('node:crypto');
const {readFileSync} = require('node:fs');
const key = createPublicKey(readFileSync(process.argv[1]));
if (!verify('RSA-SHA256', readFileSync(0), key, Buffer.from(process.argv[2], 'base64'))) process.exit(1);
"""


def subject():
    spec = spec_from_file_location("android_content_update", TOOL)
    mod = module_from_spec(spec)
    old_bytecode = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        spec.loader.exec_module(mod)
    finally:
        sys.dont_write_bytecode = old_bytecode
    return mod


def make_zip(path, entries, compression=zipfile.ZIP_DEFLATED, comment=b""):
    with zipfile.ZipFile(path, "w", compression=compression) as out:
        out.comment = comment
        for name, data in entries:
            out.writestr(name, data)


class ContentUpdate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if NODE is None:
            raise RuntimeError("Node.js is required for the real RSA signature tests")
        cls.keys = tempfile.TemporaryDirectory(prefix="android-content-signature-")
        cls.addClassCleanup(cls.keys.cleanup)
        cls.key = Path(cls.keys.name) / "test-only-private.pem"
        cls.public = Path(cls.keys.name) / "test-only-public.pem"
        subprocess.run([NODE, "-e", GENERATE, "--", str(cls.key), str(cls.public)], check=True, timeout=10)

    def setUp(self):
        root = tempfile.TemporaryDirectory(prefix="android-content-fixture-")
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.base = self.root / "base.zip"
        self.target = self.root / "target.zip"
        self.delta = self.root / "content.zip"
        self.desc = self.root / "content.json"
        make_zip(self.base, [("android-start.mjs", SENTINEL)])
        make_zip(self.target, [("android-start.mjs", SENTINEL)])

    def run_tool(self, *, success=True, **overrides):
        options = {"base": self.base, "target": self.target, "sequence": 42, "version": "0.2.6",
                   "min-apk-code": 20502, "url": URL, "signing-key": self.key,
                   "out-delta": self.delta, "out-descriptor": self.desc, "node": NODE}
        if not success:
            # Isolate rejected attempts so a regression does not mask later cases.
            attempt = tempfile.TemporaryDirectory(prefix="reject-", dir=self.root)
            self.addCleanup(attempt.cleanup)
            options["out-delta"] = Path(attempt.name) / "unexpected.zip"
            options["out-descriptor"] = Path(attempt.name) / "unexpected.json"
        options.update(overrides)
        command = [sys.executable, "-B", str(TOOL)]
        for key, value in options.items():
            command.extend(["--" + key, str(value)])
        result = subprocess.run(command, capture_output=True, encoding="utf-8", errors="replace", timeout=15)
        if success:
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(Path(options["out-delta"]).is_file())
            self.assertTrue(Path(options["out-descriptor"]).is_file())
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn("Traceback", result.stderr)
            self.assertFalse(Path(options["out-delta"]).exists())
            self.assertFalse(Path(options["out-descriptor"]).exists())
        self.assertFalse(list(self.root.rglob(".android-content-*.part")))
        return result

    def verify(self, canonical, descriptor):
        return subprocess.run([NODE, "-e", VERIFY, "--", str(self.public), descriptor["signature"]],
                              input=canonical, capture_output=True, timeout=10).returncode

    def test_changed_added_deleted_rebuild_signature_and_determinism(self):
        # Different payloads with the same length and CRC-32 must still be diffed.
        self.assertEqual(zlib.crc32(b"plumless"), zlib.crc32(b"buckeroo"))
        old = {"android-start.mjs": SENTINEL, "public/B.js": b"plumless", "shared/z.js": b"z",
               "shared/A.js": b"a", "LICENSE": b"stable", "public/vendor/empty.js": b""}
        new = {"public/assets/with space [1].png": b"image", "LICENSE": b"stable",
               "public/B.js": b"buckeroo", "android-start.mjs": SENTINEL, "public/vendor/empty.js": b"",
               "tools/assets/atlas.mjs": b"support utility", "node_modules/@namespace/package/thing.js": b"js",
               "public/vendor/new-empty.js": b""}
        make_zip(self.base, old.items(), zipfile.ZIP_STORED)
        make_zip(self.target, [("public/", b""), *new.items()], comment=b"fixture")
        self.run_tool()
        a = self.delta.read_bytes()
        signed_bytes = self.desc.read_bytes()
        descriptor = json.loads(signed_bytes)
        self.assertEqual(set(descriptor), {"schema", "sequence", "version", "minApkCode", "baseSha256",
                                          "targetSha256", "url", "sha256", "size", "signature"})
        self.assertEqual(descriptor["schema"], 1)
        self.assertEqual(descriptor["baseSha256"], sha256(self.base.read_bytes()).hexdigest())
        self.assertEqual(descriptor["targetSha256"], sha256(self.target.read_bytes()).hexdigest())
        self.assertEqual(descriptor["size"], len(a))
        self.assertEqual(descriptor["sha256"], sha256(a).hexdigest())
        self.assertEqual(len(base64.b64decode(descriptor["signature"], validate=True)), 384)
        canonical = (f"SP-ANDROID-CONTENT-1\n42\n0.2.6\n20502\n{descriptor['baseSha256']}\n"
                     f"{descriptor['targetSha256']}\n{URL}\n{sha256(a).hexdigest()}\n{len(a)}\n").encode("utf-8")
        self.assertEqual(self.verify(canonical, descriptor), 0)
        self.assertNotEqual(self.verify(canonical[:-1], descriptor), 0)
        self.assertNotEqual(self.verify(canonical.replace(b"\n42\n", b"\n43\n"), descriptor), 0)
        self.assertNotIn(b"PRIVATE KEY", a + signed_bytes)
        changed = sorted(name for name, value in new.items() if old.get(name) != value)
        with zipfile.ZipFile(self.delta) as out:
            self.assertEqual(out.namelist(), ["delta.json", *changed])
            self.assertTrue(all(not info.is_dir() and info.date_time == (1980, 1, 1, 0, 0, 0)
                                for info in out.infolist()))
            manifest = json.loads(out.read("delta.json"))
            self.assertEqual(manifest, {
                "schema": 1, "baseSha256": descriptor["baseSha256"], "targetSha256": descriptor["targetSha256"],
                "files": [{"path": name, "size": len(new[name]), "sha256": sha256(new[name]).hexdigest()}
                          for name in changed], "delete": ["shared/A.js", "shared/z.js"]})
            # A device may skip earlier releases: reconstruct from embedded base alone.
            merged = {name: data for name, data in old.items() if name not in manifest["delete"]}
            merged.update({name: out.read(name) for name in changed})
            self.assertEqual(merged, new)
            merged.update({name: out.read(name) for name in changed})
            self.assertEqual(merged, new)
        alt_delta, alt_desc = self.root / "again.zip", self.root / "again.json"
        self.run_tool(**{"out-delta": alt_delta, "out-descriptor": alt_desc})
        self.assertEqual(alt_delta.read_bytes(), a)
        self.assertEqual(alt_desc.read_bytes(), signed_bytes)

    def test_identical_content_different_archives(self):
        make_zip(self.target, [("android-start.mjs", SENTINEL)], zipfile.ZIP_STORED)
        self.run_tool()
        with zipfile.ZipFile(self.delta) as out:
            self.assertEqual(out.namelist(), ["delta.json"])
            m = json.loads(out.read("delta.json"))
            self.assertNotEqual(m["baseSha256"], m["targetSha256"])
            self.assertEqual(m["files"], [])
            self.assertEqual(m["delete"], [])

    def test_documents_different_zip_releases_without_carrying_content_forward(self):
        old = [("android-start.mjs", SENTINEL), ("public/old.js", b"embedded")]
        make_zip(self.base, old)
        make_zip(self.target, [("android-start.mjs", SENTINEL), ("public/old.js", b"changed"),
                              ("public/transient.js", b"only in release 41")])
        self.run_tool(sequence=41)
        make_zip(self.target, old + [("public/final.js", b"only in release 42")])
        delta, desc = self.root / "second.zip", self.root / "second.json"
        self.run_tool(**{"out-delta": delta, "out-descriptor": desc})
        with zipfile.ZipFile(delta) as out:
            self.assertEqual(out.namelist(), ["delta.json", "public/final.js"])
            manifest = json.loads(out.read("delta.json"))
            self.assertEqual(manifest["delete"], [])
            self.assertEqual(manifest["baseSha256"], json.loads(self.desc.read_bytes())["baseSha256"])

    def test_path_policy_applies_to_both_inputs_and_to_prefixes(self):
        bad_paths = ("/public/a", "public/../a", "public\\a", "public/with\nnewline", "public/中文.js",
                     "public/drive:c", "public/a//b", "public/period.", "public/space ", "public/CONIN$.jpg",
                     "public/NUL .png", "public/.studio-key", "public/logs/today.txt", "server/profile.json",
                     "node_modules/example/private-data.json", "shared/key.PEM", "classes.dex", "delta.json",
                     "tools/android-content-update.py", "assets/game.zip", "public/" + "a" * 256)
        for i, name in enumerate(bad_paths):
            with self.subTest(name=name):
                input_zip = self.base if i % 2 else self.target
                make_zip(self.base, [("android-start.mjs", SENTINEL)])
                make_zip(self.target, [("android-start.mjs", SENTINEL)])
                if name == "public\\a":
                    # zipfile normalizes backslashes when writing on Windows.
                    make_zip(input_zip, [("public/a", b"not game data")])
                    input_zip.write_bytes(input_zip.read_bytes().replace(b"public/a", b"public\\a"))
                else:
                    make_zip(input_zip, [("android-start.mjs", SENTINEL), (name, b"not game data")])
                self.run_tool(success=False)
        make_zip(self.base, [("android-start.mjs", SENTINEL)])
        collisions = [("public/x.js", "public/x.js"), ("public/a.js", "public/A.js"),
                      ("public/Foo/x", "public/foo/y"), ("public/file", "public/file/sub.js")]
        for a, b in collisions:
            with self.subTest(a=a, b=b), warnings.catch_warnings():
                warnings.simplefilter("ignore", UserWarning)
                make_zip(self.target, [(a, b"one"), (b, b"two")])
                self.run_tool(success=False)
        make_zip(self.base, [("android-start.mjs", SENTINEL), ("public/asset.js", b"old")])
        make_zip(self.target, [("android-start.mjs", SENTINEL), ("public/Asset.js", b"new")])
        self.assertIn("Incompatible base/target", self.run_tool(success=False).stderr)

    def test_embedded_base_shape_and_entrypoint(self):
        make_zip(self.base, [("public/", b""), ("android-start.mjs", SENTINEL)])
        self.assertIn("may not contain directory", self.run_tool(success=False).stderr)
        make_zip(self.base, [("android-start.mjs", SENTINEL)])
        make_zip(self.target, [("public/a", b"a")])
        self.assertIn("must contain android-start.mjs", self.run_tool(success=False).stderr)

    def test_zip_layout_safety(self):
        symlink = zipfile.ZipInfo("public/link")
        symlink.create_system = 3
        symlink.external_attr = (stat.S_IFLNK | 0o777) << 16
        make_zip(self.target, [(symlink, b"../android-start.mjs")])
        self.run_tool(success=False)
        make_zip(self.target, [("public/", b"nonempty"), ("public/valid.js", SENTINEL)])
        self.run_tool(success=False)
        # Put this member first so its data starts at 30 + len('public/a').
        make_zip(self.target, [("public/a", b"a"), ("android-start.mjs", SENTINEL)], zipfile.ZIP_STORED)
        clean = self.target.read_bytes()
        # CPython truncates NUL in ZipInfo.filename; orig_filename still exposes it.
        for damaged in (clean.replace(b"public/a", b"public/\x00"), clean.replace(b"public/a", b"public/b", 1),
                        b"prefix" + clean, clean + b"trailing", clean[:38] + b"b" + clean[39:]):
            self.target.write_bytes(damaged)
            self.run_tool(success=False)
        with zipfile.ZipFile(self.target, "w") as out, out.open("public/x", "w", force_zip64=True) as item:
            item.write(b"small ZIP64 record")
        self.run_tool(success=False)

    def test_data_descriptors_and_bounded_inflation(self):
        class Pipe(io.BytesIO):
            def seek(self, *_args):
                raise io.UnsupportedOperation("no seeking")

        stream = Pipe()
        data = b"x" * (3 * 1024**2 + 7)
        make_zip(stream, [("public/a", data), ("android-start.mjs", SENTINEL)])
        self.target.write_bytes(stream.getvalue())
        self.run_tool()
        with zipfile.ZipFile(self.delta) as out:
            self.assertEqual(out.read("public/a"), data)
        invalid = stream.getvalue()
        loc = invalid.index(b"PK\x07\x08")
        self.target.write_bytes(invalid[:loc + 4] + struct.pack("<I", 0) + invalid[loc + 8:])
        self.delta.unlink()
        self.desc.unlink()
        self.assertIn("Invalid ZIP data descriptor", self.run_tool(success=False).stderr)

    def test_release_metadata_validation_and_output_collision(self):
        for bad in ("https://github.com.evil.test/", URL.replace("https:", "http:"), URL + "?download=1",
                    URL.replace("android-v0.2.6", "android-updates"), URL.replace(".zip", ".apk"),
                    URL.replace("/content-", "/../content-"), URL.replace("content-", "a%2Fb")):
            with self.subTest(url=bad):
                self.run_tool(success=False, url=bad)
        for invalid in ({"version": "v0.2.6\n"}, {"version": "a" * 65}, {"sequence": 0},
                        {"sequence": 2**53}, {"sequence": "1.0"}, {"min-apk-code": -12},
                        {"signing-key": self.public}, {"node": self.root / "missing-node"}):
            with self.subTest(invalid=invalid):
                self.run_tool(success=False, **invalid)
        self.run_tool(success=False, **{"out-delta": self.delta, "out-descriptor": self.delta})
        self.delta.write_bytes(b"keep this previous artifact")
        other = self.root / "other.json"
        existing = self._existing_output_result(other)
        self.assertNotEqual(existing.returncode, 0)
        self.assertIn("Output already exists", existing.stderr)
        self.assertEqual(self.delta.read_bytes(), b"keep this previous artifact")
        self.assertFalse(other.exists())

    def _existing_output_result(self, descriptor):
        command = [sys.executable, "-B", str(TOOL), "--base", str(self.base), "--target", str(self.target),
                   "--sequence", "1", "--version", "1", "--min-apk-code", "1", "--url", URL,
                   "--signing-key", str(self.key), "--out-delta", str(self.delta), "--out-descriptor", str(descriptor)]
        return subprocess.run(command, capture_output=True, encoding="utf-8", errors="replace", timeout=10)

    def test_caps_checked_before_publishing(self):
        tool = subject()
        make_zip(self.target, [("android-start.mjs", SENTINEL), ("public/a", b"hello"), ("public/b", b"world")])
        with patch.object(tool, "MAX_FILES", 1), self.target.open("rb") as stream:
            with self.assertRaisesRegex(tool.BuildError, "records"):
                tool.inspect(stream)
        with patch.object(tool, "MAX_PAYLOAD_BYTES", 9), self.target.open("rb") as stream:
            with self.assertRaisesRegex(tool.BuildError, "4 GiB"):
                tool.inspect(stream)
        args = tool.argparse.Namespace(base=self.base, target=self.target, sequence=42, version="1",
                                       min_apk_code=20502, url=URL, signing_key=self.key,
                                       out_delta=self.delta, out_descriptor=self.desc, node=NODE)
        for constant, maximum, message in (
            ("MAX_MANIFEST_BYTES", 100, "delta.json exceeds"), ("MAX_DELTA_BYTES", 200, "download size limit"),
        ):
            with self.subTest(constant=constant), patch.object(tool, "load_progress", return_value=None), \
                    patch.object(tool, constant, maximum):
                with self.assertRaisesRegex(tool.BuildError, message):
                    tool.build(args)
                self.assertFalse(self.delta.exists() or self.desc.exists())
                self.assertFalse(list(self.root.glob(".android-content-*.part")))


if __name__ == "__main__":
    unittest.main(verbosity=2)
