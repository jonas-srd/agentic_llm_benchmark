"""Build the private benchmark lookup from WHO's pinned English ICD-11 MMS release."""
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile

RELEASE = "2026-01"
ARCHIVE = "SimpleTabulation-ICD-11-MMS-en.zip"
URL = f"https://icdcdn.who.int/static/releasefiles/{RELEASE}/{ARCHIVE}"
SHA256 = "f1356588f40953a83e3af2b662deab47c5e269f944d1ea4ed0cfeb2007c7cd39"
DEST = Path(__file__).resolve().parents[1] / "data" / "icd11" / f"mms-en-{RELEASE}.json"


def main():
    if len(sys.argv) > 2:
        sys.exit("Usage: python scripts/prepare-icd11.py [WHO-archive.zip]")
    if len(sys.argv) == 2:
        archive = Path(sys.argv[1]).read_bytes()
    else:
        with urlopen(URL, timeout=60) as response:
            archive = response.read()
    if hashlib.sha256(archive).hexdigest() != SHA256:
        sys.exit("Unexpected WHO archive checksum for release " + RELEASE)
    with ZipFile(io.BytesIO(archive)) as zipped:
        with zipped.open(ARCHIVE.replace(".zip", ".txt")) as raw:
            rows = csv.DictReader(io.TextIOWrapper(raw, "utf-8-sig", newline=""), delimiter="\t")
            entries = [[r["Code"], r["Title"].lstrip("- "), r["ChapterNo"]] for r in rows
                       if r.get("ClassKind") == "category" and r["ChapterNo"].isdigit()]
    if len(entries) != 18375 or len({code for code, _, _ in entries}) != len(entries):
        sys.exit("Incomplete WHO category list")
    DEST.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=DEST.parent, delete=False, mode="wb") as out:
        out.write(json.dumps(entries, ensure_ascii=False, separators=(",", ":")).encode())
    os.replace(out.name, DEST)
    print(f"{len(entries)} categories written to {DEST}")


if __name__ == "__main__":
    main()
