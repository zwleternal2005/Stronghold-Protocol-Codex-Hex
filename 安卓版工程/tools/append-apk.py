import shutil
import sys
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

apk, build, payload = map(Path, sys.argv[1:])
entries = [(build / "classes.dex", "classes.dex"), (payload, "assets/game.zip")]
for library in sorted((build / "lib" / "arm64-v8a").glob("*.so")):
    entries.append((library, library.relative_to(build).as_posix()))
with ZipFile(apk, "a", compression=ZIP_STORED) as archive:
    for source, name in entries:
        with source.open("rb") as reader, archive.open(name, "w") as writer:
            shutil.copyfileobj(reader, writer, 1024 * 1024)
