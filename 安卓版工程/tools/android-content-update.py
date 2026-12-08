#!/usr/bin/env python3
"""Build a cumulative Android content update from two built game.zip files.

Use the exact embedded base (for a published APK, extract assets/game.zip first).
Inputs must be single-disk ZIP32 archives (stored or deflated entries). The base
must have no directory records, like the app's embedded archive. The two new
outputs go in existing directories on filesystems supporting hard links.
This only builds local release artifacts; it does not upload or edit a feed.
Keep the APK signing key outside the checkout; Node reads the unencrypted RSA PEM
(PKCS#8 or PKCS#1) directly, and only the resulting signature is written to disk.
"""

import argparse
import base64
from contextlib import contextmanager
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
import tempfile
import zipfile
import zlib


MAX_FILES = 65_000
MAX_PAYLOAD_BYTES = 4 * 1024**3
MAX_MANIFEST_BYTES = 4 * 1024**2
MAX_DELTA_BYTES = 2_000_000_000
MAX_SAFE_INTEGER = (1 << 53) - 1
MAX_PATH = 1024
BLOCK = 1024**2
ZIP32_LIMIT = 0xFFFFFFFF
RELEASE_URL = re.compile(
    r"https://github\.com/zwleternal2005/Stronghold-Protocol-Codex-Hex/releases/download/"
    r"android-v[0-9A-Za-z.-]+/[0-9A-Za-z][0-9A-Za-z._-]*\.zip"
)
DISPLAY_VERSION = re.compile(r"[0-9A-Za-z.-]{1,64}")

# Match the Android packer's game namespace, never the APK or user-data tree.
GAME_ROOTS = frozenset("server shared data schemas public packs launcher node_modules".split())
GAME_FILES = frozenset({
    "LICENSE", "NOTICE.md", "THIRD-PARTY-NOTICES.md", "android-start.mjs", "package.json",
    *(f"tools/assets/{name}.mjs" for name in (
        "anim-roles", "atlas", "cache", "env-proxy", "network", "official-tables", "skel", "sources",
    )),
})
PRIVATE_NAME = re.compile(
    r"^(?:\.|__pycache__$|secrets?(?:[._-]|$)|credentials?(?:[._-]|$)|"
    r"private(?:[._-]|$)|profile(?:[._-]|$)|local-doctor(?:[._-]|$)|logs?$|sessions?$|records?$)"
    r"|(?:~|\.(?:log|tmp|bak|old|orig|pem|key|pfx|p12|sqlite3?|db))$", re.IGNORECASE,
)
WINDOWS_DEVICE = re.compile(r"(?:con|prn|aux|nul|conin\$|conout\$|com[1-9]|lpt[1-9])", re.IGNORECASE)
INVALID_CHARS = frozenset('<>:"\\|?*')

EOCD = struct.Struct("<4s4H2IH")
LOCAL_HEADER = struct.Struct("<4s5H3I2H")
ZIP_DESCRIPTOR = struct.Struct("<III")

NODE_SIGNER = r"""
'use strict';
const {readFileSync} = require('node:fs');
const {createPrivateKey, sign, constants} = require('node:crypto');
try {
  const pem = readFileSync(process.argv[1]);
  if (!/^\s*-----BEGIN (?:RSA )?PRIVATE KEY-----\r?\n/.test(pem.toString('utf8'))) process.exit(2);
  const key = createPrivateKey({key: pem, format: 'pem'});
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048) process.exit(3);
  const signature = sign('sha256', readFileSync(0), {key, padding: constants.RSA_PKCS1_PADDING});
  process.stdout.write(signature.toString('base64'));
} catch {
  process.exit(2);
}
"""


class BuildError(ValueError):
    """Invalid release inputs or an output that would be rejected by the app."""


def load_progress():
    override = os.environ.get("DSH_PYTHON_PROGRESS_HELPER")
    path = Path(override) if override else Path.home() / ".dsh" / "script-progress" / "progress.py"
    if not path.is_file():
        if override or os.environ.get("DSH_PROGRESS_DIR"):
            raise BuildError(f"Cannot find shared Python progress helper: {path}")
        return None  # Standalone use outside DSH has no progress helper installed.
    spec = spec_from_file_location("_android_content_progress", path)
    if spec is None or spec.loader is None:
        raise BuildError(f"Cannot load shared Python progress helper: {path}")
    helper = module_from_spec(spec)
    # Loading the shared helper must not leave a machine-local .pyc in a checkout.
    old_bytecode = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        spec.loader.exec_module(helper)
    finally:
        sys.dont_write_bytecode = old_bytecode
    return helper.Progress


@contextmanager
def byte_progress(progress_class, total, label):
    if progress_class is None or total == 0:
        yield lambda _count: None
        return
    progress = progress_class(total=total, label=label, unit="B")
    progress.update(0)
    count = 0

    def advance(size):
        nonlocal count
        count += size
        progress.update(count)

    try:
        yield advance
    except BaseException:
        progress.close(state="failed")
        raise
    else:
        progress.close()


def check_path(path, directory):
    parts = path.split("/")
    if len(path) > MAX_PATH or any(
        not part or len(part) > 255 or part == "-" or part[-1] in " ."
        or not all(" " <= char <= "~" and char not in INVALID_CHARS for char in part)
        or WINDOWS_DEVICE.fullmatch(part.partition(".")[0].rstrip(" ")) or PRIVATE_NAME.search(part)
        for part in parts
    ):
        raise BuildError(f"Unsafe or private payload path: {path!r}")
    if directory:
        allowed = parts[0] in GAME_ROOTS or any(p.startswith(path + "/") for p in GAME_FILES)
    else:
        allowed = (len(parts) > 1 and parts[0] in GAME_ROOTS) or path in GAME_FILES
    if not allowed:
        raise BuildError(f"Not a game payload path: {path!r}")
    return parts


def remember_path(index, parts, directory):
    path = ""
    for depth, part in enumerate(parts):
        path = path + "/" + part if path else part
        key = path.lower()
        value = (path, directory or depth < len(parts) - 1)
        if index.setdefault(key, value) != value:
            raise BuildError(f"Case or file/directory collision: {index[key][0]!r}, {path!r}")


def read_exact(source, length):
    block = source.read(length)
    if len(block) != length:
        raise BuildError("Truncated ZIP record")
    return block


def check_extras(extra):
    at = 0
    while at < len(extra):
        if at + 4 > len(extra):
            raise BuildError("Truncated ZIP extra field")
        tag, length = struct.unpack_from("<HH", extra, at)
        at += 4 + length
        if at > len(extra):
            raise BuildError("Truncated ZIP extra field")
        if tag in (0x0001, 0x7075):  # ZIP64 or a second (Unicode) pathname.
            raise BuildError("ZIP64 and alternate Unicode paths are not supported")


def check_footer(source, archive, count):
    source.seek(0, os.SEEK_END)
    size = source.tell()
    if size >= ZIP32_LIMIT:
        raise BuildError("Input game.zip exceeds ZIP32 size")
    tail_start = max(0, size - EOCD.size - 65535)
    source.seek(tail_start)
    tail = source.read()
    end = tail.rfind(b"PK\x05\x06")
    if end < 0 or len(tail) - end < EOCD.size:
        raise BuildError("Missing ZIP32 end record")
    _, disk, directory_disk, disk_count, total_count, directory_size, offset, comment_len = EOCD.unpack_from(tail, end)
    if (disk or directory_disk or disk_count != count or total_count != count
            or offset != archive.start_dir or offset + directory_size != tail_start + end
            or end + EOCD.size + comment_len != len(tail)):
        raise BuildError("Expected a contiguous, single-disk ZIP32 game archive")
    return size


def locate_entry(source, info, offset, end, directory):
    if info.header_offset != offset or offset + LOCAL_HEADER.size > end:
        raise BuildError(f"Overlapping, missing or hidden local ZIP entry near {info.orig_filename!r}")
    source.seek(offset)
    signature, _, flags, method, _, _, crc, compressed, size, name_len, extra_len = LOCAL_HEADER.unpack(
        read_exact(source, LOCAL_HEADER.size)
    )
    name = read_exact(source, name_len)
    check_extras(read_exact(source, extra_len))
    if (signature != b"PK\x03\x04" or name != info.orig_filename.encode("ascii")
            or flags != info.flag_bits or method != info.compress_type):
        raise BuildError(f"Local/central ZIP header mismatch: {info.orig_filename!r}")
    data = source.tell()
    data_end = data + info.compress_size
    expected = (info.CRC, info.compress_size, info.file_size)
    if flags & 8:
        if any(actual not in (0, wanted) for actual, wanted in zip((crc, compressed, size), expected)):
            raise BuildError(f"Conflicting local ZIP sizes: {info.orig_filename!r}")
        source.seek(data_end)
        length = end - data_end
        if length == ZIP_DESCRIPTOR.size + 4 and read_exact(source, 4) == b"PK\x07\x08":
            length -= 4
        if length != ZIP_DESCRIPTOR.size or ZIP_DESCRIPTOR.unpack(read_exact(source, length)) != expected:
            raise BuildError(f"Invalid ZIP data descriptor: {info.orig_filename!r}")
    elif data_end != end or (crc, compressed, size) != expected:
        raise BuildError(f"Invalid ZIP entry size or CRC fields: {info.orig_filename!r}")
    if directory and info.file_size != 0:
        raise BuildError(f"ZIP directory carries data: {info.orig_filename!r}")
    return data


def inspect(source):
    """Inspect both central and local directory views (the app may stream local records)."""
    with zipfile.ZipFile(source) as archive:
        infos = archive.infolist()
        # Explicit directory records are permitted on input, but are never shipped.
        if not 1 <= len(infos) <= MAX_FILES:
            raise BuildError(f"Input ZIP must have 1–{MAX_FILES} records including any directory records")
        size = check_footer(source, archive, len(infos))
        files, directories, index, seen = {}, [], {}, set()
        raw_total = offset = 0
        infos.sort(key=lambda info: info.header_offset)
        ends = [info.header_offset for info in infos[1:]] + [archive.start_dir]
        for info, end in zip(infos, ends):
            directory = info.orig_filename.endswith("/")
            name = info.orig_filename[:-1] if directory else info.orig_filename
            parts = check_path(name, directory)
            remember_path(index, parts, directory)
            if name in seen:
                raise BuildError(f"Duplicate ZIP entry: {name!r}")
            seen.add(name)
            mode = stat.S_IFMT(info.external_attr >> 16) if info.create_system == 3 else 0
            type_ok = mode in (0, stat.S_IFDIR if directory else stat.S_IFREG)
            flags_ok = not (info.flag_bits & ~(0x808 | (0x6 if info.compress_type == zipfile.ZIP_DEFLATED else 0)))
            if (not type_ok or (not directory and info.external_attr & 0x10)
                    or info.external_attr & 0x400  # DOS reparse point
                    or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    or not flags_ok or (info.flag_bits & 8 and info.compress_type == zipfile.ZIP_STORED)
                    or not 0 <= info.file_size < ZIP32_LIMIT or not 0 <= info.compress_size < ZIP32_LIMIT
                    or (info.compress_type == zipfile.ZIP_STORED and info.compress_size != info.file_size)):
                raise BuildError(f"Unsupported ZIP entry type, flags, compression or size: {name!r}")
            check_extras(info.extra)
            raw_total += info.file_size
            if raw_total > MAX_PAYLOAD_BYTES:
                raise BuildError("Uncompressed game files exceed 4 GiB")
            data = locate_entry(source, info, offset, end, directory)
            offset = end
            if directory:
                directories.append((info, data))
            else:
                files[name] = (info, data)
        if not files:
            raise BuildError("Input game.zip has no payload files")
        return files, directories, index, size, raw_total


def content_blocks(source, entry):
    """Stream bytes with strict size/CRC and DEFLATE EOF checks, bounded by BLOCK."""
    info, offset = entry
    inflater = zlib.decompressobj(-15) if info.compress_type == zipfile.ZIP_DEFLATED else None
    source.seek(offset)
    left, size, crc = info.compress_size, 0, 0
    while left or (inflater is not None and not inflater.eof):
        pending = read_exact(source, min(left, BLOCK))
        left -= len(pending)
        while True:
            block = pending if inflater is None else inflater.decompress(pending, BLOCK)
            if inflater is not None and (inflater.unused_data or (inflater.eof and left)):
                raise BuildError(f"Unexpected bytes after end of DEFLATE stream: {info.orig_filename!r}")
            size += len(block)
            if size > info.file_size:
                raise BuildError(f"Inflated ZIP entry exceeds declared size: {info.orig_filename!r}")
            if block:
                crc = zlib.crc32(block, crc)
                yield block
            if inflater is None or not inflater.unconsumed_tail:
                break
            pending = inflater.unconsumed_tail
        if not pending and not block and inflater is not None and not inflater.eof:
            raise BuildError(f"Truncated DEFLATE stream: {info.orig_filename!r}")
    if size != info.file_size or crc != info.CRC:
        raise BuildError(f"Invalid payload size or CRC: {info.orig_filename!r}")


def hash_blocks(blocks, advance):
    digest = sha256()
    for block in blocks:
        digest.update(block)
        advance(len(block))
    return digest.hexdigest()


def hash_file(source, size, progress_class, label):
    source.seek(0)
    with byte_progress(progress_class, size, label) as advance:
        digest = sha256()
        remaining = size
        while remaining:
            block = read_exact(source, min(remaining, BLOCK))
            remaining -= len(block)
            digest.update(block)
            advance(len(block))
        if source.read(1):
            raise BuildError("ZIP grew while being read")
        return digest.hexdigest()


def hash_payload(source, files, directories, raw_total, progress_class, label):
    for entry in directories:
        # Validate empty directories too, including their deflate stream if any.
        for _ in content_blocks(source, entry):
            pass
    with byte_progress(progress_class, raw_total, label) as advance:
        return {name: (entry[0].file_size, hash_blocks(content_blocks(source, entry), advance))
                for name, entry in files.items()}


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=True, separators=(",", ":")) + "\n").encode("ascii")


def canonical_signature_input(descriptor):
    values = [descriptor[key] for key in (
        "sequence", "version", "minApkCode", "baseSha256", "targetSha256", "url", "sha256", "size",
    )]
    return ("SP-ANDROID-CONTENT-1\n" + "\n".join(map(str, values)) + "\n").encode("utf-8")


def sign_descriptor(descriptor, key, node):
    try:
        result = subprocess.run([node, "-e", NODE_SIGNER, "--", str(key.resolve(strict=True))],
                                input=canonical_signature_input(descriptor), capture_output=True, timeout=30)
    except FileNotFoundError as error:
        raise BuildError("Node.js or the signing PEM was not found; use --node to select Node.js") from error
    if result.returncode == 3:
        raise BuildError("Signing key must be RSA PKCS#1 capable and at least 2048 bits (3072 preferred)")
    if result.returncode:
        raise BuildError("Signing failed; expected an unencrypted RSA private PEM and working Node.js")
    signature = result.stdout.decode("ascii")
    if len(signature) > 2048 or len(base64.b64decode(signature, validate=True)) < 256:
        raise BuildError("Signing returned an invalid RSA signature")
    return signature


def fixed_entry(name, size):
    info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 3
    info.external_attr = (stat.S_IFREG | 0o644) << 16
    info.file_size = size
    return info


def write_delta(path, target, entries, manifest, manifest_bytes, progress_class):
    total = sum(file["size"] for file in manifest["files"])
    with zipfile.ZipFile(path, "w", allowZip64=False) as output:
        output.writestr(fixed_entry("delta.json", len(manifest_bytes)), manifest_bytes)
        with byte_progress(progress_class, total, "write-android-delta") as advance:
            for file in manifest["files"]:
                name = file["path"]
                digest = sha256()
                with output.open(fixed_entry(name, file["size"]), "w") as member:
                    for block in content_blocks(target, entries[name]):
                        member.write(block)
                        digest.update(block)
                        advance(len(block))
                if digest.hexdigest() != file["sha256"]:
                    raise BuildError(f"Target ZIP changed while writing {name!r}")
                if output.fp.tell() > MAX_DELTA_BYTES:
                    raise BuildError("Delta ZIP exceeds the Android download size limit")


@contextmanager
def staged_file(destination):
    # Beside the final name so the completed file can be published without copies.
    fd, name = tempfile.mkstemp(prefix=".android-content-", suffix=".part", dir=destination.parent)
    os.close(fd)
    temp = Path(name)
    try:
        yield temp
    finally:
        temp.unlink(missing_ok=True)


def publish(delta_tmp, delta, descriptor_tmp, descriptor):
    # Hard-linking the completed file atomically claims a new name without ever
    # truncating a prior artifact, including if another process races the build.
    os.link(delta_tmp, delta)
    try:
        os.link(descriptor_tmp, descriptor)
    except BaseException:
        if delta.exists() and delta.samefile(delta_tmp):
            delta.unlink()
        raise


def fingerprint(source):
    info = os.fstat(source.fileno())
    return info.st_size, info.st_mtime_ns, info.st_ctime_ns


def build(args):
    for output in (args.out_delta, args.out_descriptor):
        if os.path.lexists(output):
            raise BuildError(f"Output already exists: {output}")
    if args.out_delta.resolve() == args.out_descriptor.resolve():
        raise BuildError("Use distinct paths for the delta ZIP and signed descriptor")
    if not args.signing_key.is_file():
        raise BuildError("The signing key must be a file")
    progress_class = load_progress()
    with (args.base.open("rb") as base, args.target.open("rb") as target,
          staged_file(args.out_delta) as delta_tmp, staged_file(args.out_descriptor) as descriptor_tmp):
        base_stat, target_stat = fingerprint(base), fingerprint(target)
        base_files, base_dirs, base_index, base_size, base_total = inspect(base)
        target_files, target_dirs, target_index, target_size, target_total = inspect(target)
        if base_dirs:
            raise BuildError("Embedded base game.zip may not contain directory records")
        if "android-start.mjs" not in base_files or "android-start.mjs" not in target_files:
            raise BuildError("Both game.zip files must contain android-start.mjs")
        # The app combines additions and embedded paths; do not generate transactions
        # that would depend on case folding or file/directory replacement order.
        for key in base_index.keys() & target_index.keys():
            if base_index[key] != target_index[key]:
                raise BuildError(f"Incompatible base/target path transition: {base_index[key][0]!r}, {target_index[key][0]!r}")
        base_sha = hash_file(base, base_size, progress_class, "hash-android-base-zip")
        target_sha = hash_file(target, target_size, progress_class, "hash-android-target-zip")
        base_payload = hash_payload(base, base_files, base_dirs, base_total, progress_class, "hash-android-base-payload")
        target_payload = hash_payload(target, target_files, target_dirs, target_total, progress_class, "hash-android-target-payload")
        changed = [{"path": name, "size": size, "sha256": digest}
                   for name, (size, digest) in sorted(target_payload.items()) if base_payload.get(name) != (size, digest)]
        deleted = sorted(base_payload.keys() - target_payload.keys())
        if len(changed) + len(deleted) > MAX_FILES:
            raise BuildError(f"Delta has more than {MAX_FILES} changed and deleted paths combined")
        manifest = {"schema": 1, "baseSha256": base_sha, "targetSha256": target_sha,
                    "files": changed, "delete": deleted}
        manifest_bytes = json_bytes(manifest)
        if len(manifest_bytes) > MAX_MANIFEST_BYTES:
            raise BuildError("delta.json exceeds 4 MiB")
        write_delta(delta_tmp, target, target_files, manifest, manifest_bytes, progress_class)
        if fingerprint(base) != base_stat or fingerprint(target) != target_stat:
            raise BuildError("Input game.zip changed during the build")
        size = delta_tmp.stat().st_size
        if size > MAX_DELTA_BYTES:
            raise BuildError("Delta ZIP exceeds the Android download size limit")
        with delta_tmp.open("rb") as delta:
            digest = hash_file(delta, size, progress_class, "hash-android-delta-zip")
        descriptor = {"schema": 1, "sequence": args.sequence, "version": args.version, "minApkCode": args.min_apk_code,
                      "baseSha256": base_sha, "targetSha256": target_sha, "url": args.url, "sha256": digest, "size": size}
        descriptor["signature"] = sign_descriptor(descriptor, args.signing_key, args.node)
        descriptor_tmp.write_bytes((json.dumps(descriptor, ensure_ascii=True, indent=2) + "\n").encode("ascii"))
        publish(delta_tmp, args.out_delta, descriptor_tmp, args.out_descriptor)
    return len(changed), len(deleted), size


def positive_integer(value):
    if not re.fullmatch(r"[0-9]{1,16}", value) or not 1 <= int(value) <= MAX_SAFE_INTEGER:
        raise argparse.ArgumentTypeError(f"expected an integer from 1 to {MAX_SAFE_INTEGER}")
    return int(value)


def version(value):
    if not DISPLAY_VERSION.fullmatch(value):
        raise argparse.ArgumentTypeError("expected 1–64 characters from [0-9A-Za-z.-]")
    return value


def official_url(value):
    if not RELEASE_URL.fullmatch(value):
        raise argparse.ArgumentTypeError("expected a .zip GitHub release asset URL in the official repo under android-v…")
    return value


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                                     allow_abbrev=False)
    parser.add_argument("--base", required=True, type=Path, help="exact game.zip embedded in the base APK")
    parser.add_argument("--target", required=True, type=Path, help="new game.zip from pack-game.mjs")
    parser.add_argument("--sequence", required=True, type=positive_integer, help="positive, increasing content sequence")
    parser.add_argument("--version", required=True, type=version, help="human display game version")
    parser.add_argument("--min-apk-code", required=True, type=positive_integer, help="minimum Android versionCode")
    parser.add_argument("--url", required=True, type=official_url, help="official version-specific ZIP release URL")
    parser.add_argument("--signing-key", required=True, type=Path, help="unencrypted APK signing RSA private PEM")
    parser.add_argument("--out-delta", required=True, type=Path, help="new delta ZIP path (never overwritten)")
    parser.add_argument("--out-descriptor", required=True, type=Path, help="new signed JSON path (never overwritten)")
    parser.add_argument("--node", default="node", help="Node.js executable for RSA signing (default: node)")
    args = parser.parse_args(argv)
    try:
        changed, deleted, size = build(args)
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile, zipfile.LargeZipFile,
            zlib.error, subprocess.SubprocessError) as error:
        parser.exit(1, f"android-content-update: {error}\n")
    print(f"Delta: {changed} added/changed, {deleted} deleted, {size} bytes; descriptor signed.")


if __name__ == "__main__":
    main()
