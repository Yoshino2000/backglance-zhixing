"""Zips plugin/dist/package. The same files always give the same ZIP. Publishes nothing."""
import hashlib
import json
import re
import struct
import zipfile
from pathlib import Path

DIST = Path(__file__).resolve().parents[1] / "dist"
FILES = ["manifest.json", "icon.png", "background.js", "LICENSE",
         "ui/index.html", "ui/app.js", "ui/app.css", "ui/licenses.txt"]


def main():
    source = DIST / "package"
    found = sorted(p.relative_to(source).as_posix() for p in source.rglob("*") if p.is_file())
    assert found == sorted(FILES), f"Unexpected files: {set(found) ^ set(FILES)}"
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    assert re.fullmatch(r"[a-z0-9-]+", manifest["id"]) and re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"])
    icon = (source / "icon.png").read_bytes()
    width, height = struct.unpack(">II", icon[16:24])
    assert icon.startswith(b"\x89PNG") and width == height and len(icon) <= 256 * 1024
    html = (source / "ui/index.html").read_text(encoding="utf-8")
    assert "../_page.js" in html and not re.search(r"<script(?![^>]*\bsrc=)", html)

    target = DIST / f'{manifest["id"]}-{manifest["version"]}.zip'
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name in FILES:
            data = (source / name).read_bytes()
            if not name.endswith(".png"):
                data = data.decode("utf-8").replace("\r\n", "\n").encode("utf-8")
            entry = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    Path(str(target) + ".sha256").write_text(f"{digest}  {target.name}\n", encoding="utf-8", newline="\n")
    print(f"{target}  {target.stat().st_size:,} bytes  sha256 {digest}")


if __name__ == "__main__":
    main()
