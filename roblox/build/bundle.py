"""Package a private Studio playtest with only the redistributable audio."""
import hashlib
import json
from pathlib import Path
from shutil import copyfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT.parent
AUDIO = ROOT / "public/assets/audio"
BUILD = ROOT / "artifacts/roblox"
PLACE = BUILD / "Citadel-Downhill.rbxl"
SHARE = BUILD / "share"
ARCHIVE = SHARE / "Citadel-Downhill-Studio.zip"


def recordings():
    samples = json.loads((AUDIO / "manifest.json").read_text(encoding="utf-8"))["samples"]
    files = {}
    for entry in samples.values():
        if entry["license"] != "CC0-1.0":
            raise ValueError("The Studio bundle only includes CC0 recordings")
        for rel in entry["files"]:
            path = (AUDIO / rel).resolve(strict=True)
            if path.parent not in (AUDIO / "bike", AUDIO / "world") or path.suffix != ".ogg":
                raise ValueError(f"Unexpected recording {rel}")
            if path.name in files and files[path.name] != path:
                raise ValueError(f"Duplicate recording {path.name}")
            files[path.name] = path
    return files


def bundle():
    files = recordings()
    SHARE.mkdir(parents=True, exist_ok=True)
    temporary = ARCHIVE.with_suffix(".tmp")
    # The high-resolution maps live in base64 strings inside the place.
    # Deflate removes that overhead for the download. Store Ogg as is.
    with ZipFile(temporary, "w", compression=ZIP_STORED) as package:
        package.write(PLACE, PLACE.name, compress_type=ZIP_DEFLATED)
        package.write(PROJECT / "PLAY.txt", "PLAY.txt")
        package.write(ROOT / "LICENSE", "LICENSE.txt")
        package.write(AUDIO / "CREDITS.md", "Audio credits.md")
        for name, file in sorted(files.items()):
            package.write(file, "StudioAudio/" + name)
    with ZipFile(temporary) as check:
        if check.testzip() is not None or check.read(PLACE.name) != PLACE.read_bytes():
            raise ValueError("Studio bundle verification failed")
    temporary.replace(ARCHIVE)
    copyfile(PLACE, SHARE / PLACE.name)
    print(ARCHIVE, len(files), "CC0 recordings")
    for path in [ARCHIVE, SHARE / PLACE.name]:
        print(hashlib.sha256(path.read_bytes()).hexdigest(), path.name)


if __name__ == "__main__":
    bundle()
