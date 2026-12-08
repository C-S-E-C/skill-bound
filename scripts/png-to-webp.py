#!/usr/bin/env python3
"""Convert the champion sprite PNGs to lossless WebP.

The art is pixel art, so the only acceptable WebP mode is *lossless*: every
pixel and alpha value must survive bit-exactly. The script verifies that by
decoding each file it just wrote and comparing it with the source.

Usage:
  python3 scripts/png-to-webp.py                 # convert, keep the .png files
  python3 scripts/png-to-webp.py --delete        # convert, then remove the .png
  python3 scripts/png-to-webp.py --check         # verify existing .webp only

Requires Pillow with WebP support (``python3 -c "from PIL import features;
print(features.check('webp'))"``).

The .png files stay in the repository only until the conversion is accepted;
``scripts/check-champion.mjs`` runs its pixel-level checks on PNG and falls
back to header checks on WebP, so the normal flow is:

    check-champion (png, full) -> png-to-webp --delete -> check-champion (webp)
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image, features

ROOT = Path(__file__).resolve().parent.parent
CHAMPIONS = ROOT / "public" / "champions"


def human(size: int) -> str:
    return f"{size / 1024:.1f} KB" if size < 1024 * 1024 else f"{size / 1048576:.2f} MB"


def convert_one(source: Path, delete: bool, method: int) -> tuple[int, int]:
    """Return (png bytes, webp bytes). Raises on any pixel difference."""
    with Image.open(source) as image:
        rgba = image.convert("RGBA")
    target = source.with_suffix(".webp")
    rgba.save(target, "WEBP", lossless=True, quality=100, method=method, exact=True)

    with Image.open(target) as check:
        if check.mode != "RGBA" or check.size != rgba.size or check.tobytes() != rgba.tobytes():
            target.unlink(missing_ok=True)
            raise ValueError(f"pixel mismatch after lossless WebP: {source}")

    png_bytes = source.stat().st_size
    webp_bytes = target.stat().st_size
    if delete:
        source.unlink()
    return png_bytes, webp_bytes


def verify_one(source: Path) -> tuple[int, int]:
    """Compare an existing .webp against its .png source (no writes)."""
    with Image.open(source) as image:
        rgba = image.convert("RGBA")
    target = source.with_suffix(".webp")
    with Image.open(target) as check:
        if check.mode != "RGBA" or check.size != rgba.size or check.tobytes() != rgba.tobytes():
            raise ValueError(f"pixel mismatch: {target}")
    return source.stat().st_size, target.stat().st_size


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--delete", action="store_true", help="remove the .png after a verified conversion")
    parser.add_argument("--check", action="store_true", help="only verify existing .webp files")
    parser.add_argument("--method", type=int, default=6, choices=range(0, 7),
                        help="WebP compression effort 0-6 (6 = smallest, slowest)")
    parser.add_argument("--root", default=str(CHAMPIONS), help="directory to scan (default: public/champions)")
    args = parser.parse_args()

    if not features.check("webp"):
        print("Pillow has no WebP support; install a Pillow build with libwebp.", file=sys.stderr)
        return 2

    root = Path(args.root)
    if not root.is_dir():
        print(f"not a directory: {root}", file=sys.stderr)
        return 2

    sources = sorted(root.rglob("*.png"))
    if not sources:
        print(f"no PNG files under {root}", file=sys.stderr)
        return 1

    if args.check:
        mismatches = 0
        for index, source in enumerate(sources, 1):
            if not source.with_suffix(".webp").exists():
                print(f"missing .webp for {source.relative_to(ROOT)}", file=sys.stderr)
                mismatches += 1
                continue
            try:
                verify_one(source)
            except Exception as error:  # noqa: BLE001 - report and continue
                print(str(error), file=sys.stderr)
                mismatches += 1
            if index % 100 == 0 or index == len(sources):
                print(f"  checked {index}/{len(sources)}")
        print(f"{len(sources) - mismatches} ok, {mismatches} mismatch")
        return 0 if mismatches == 0 else 1

    total_png = 0
    total_webp = 0
    failures: list[str] = []
    for index, source in enumerate(sources, 1):
        try:
            png_bytes, webp_bytes = convert_one(source, args.delete, args.method)
        except Exception as error:  # noqa: BLE001 - report and continue
            failures.append(f"{source.relative_to(ROOT)}: {error}")
            continue
        total_png += png_bytes
        total_webp += webp_bytes
        if index % 100 == 0 or index == len(sources):
            print(f"  {index}/{len(sources)}  {human(total_png)} -> {human(total_webp)}")

    print(f"\n{len(sources) - len(failures)} file(s) converted, {len(failures)} failed")
    print(f"png {human(total_png)} -> webp {human(total_webp)} ({total_webp / max(1, total_png):.1%})")
    if failures:
        for line in failures:
            print("FAIL", line, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
