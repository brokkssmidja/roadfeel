#!/usr/bin/env python3
"""Draw the Roadfeel home-screen icons. No third-party image library."""

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "icons"


def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, width: int, height: int, rgba: bytearray) -> None:
    raw = b"".join(b"\x00" + bytes(rgba[y * width * 4 : (y + 1) * width * 4]) for y in range(height))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def paint(size: int, inset: float) -> bytearray:
    buf = bytearray(size * size * 4)
    bg = (18, 17, 14, 255)
    road = (58, 54, 46, 255)
    line = (230, 179, 37, 255)
    bump = (255, 77, 28, 255)
    rim = (26, 16, 12, 255)

    def put(x, y, color):
        if 0 <= x < size and 0 <= y < size:
            i = (y * size + x) * 4
            buf[i : i + 4] = bytes(color)

    for y in range(size):
        for x in range(size):
            put(x, y, bg)

    left = int(size * (0.5 - 0.16 - inset))
    right = int(size * (0.5 + 0.16 + inset * 0.2))
    top = int(size * (0.16 + inset))
    bottom = int(size * (0.86 - inset))
    for y in range(top, bottom):
        t = (y - top) / max(1, bottom - top)
        half = (right - left) * (0.72 + 0.28 * t) / 2
        cx = size * 0.5 + math.sin(t * 1.2) * size * 0.015
        x0 = int(cx - half)
        x1 = int(cx + half)
        for x in range(x0, x1):
            put(x, y, road)
        if int(t * 18) % 3 != 0:
            for x in range(int(cx - size * 0.012), int(cx + size * 0.012)):
                put(x, y, line)

    cx = int(size * 0.56)
    cy = int(size * (0.68 - inset * 0.3))
    radius = int(size * 0.055)
    for y in range(cy - radius - 2, cy + radius + 3):
        for x in range(cx - radius - 2, cx + radius + 3):
            d = math.hypot(x - cx, y - cy)
            if d <= radius + 1.6:
                put(x, y, rim if d > radius - 0.4 else bump)
    return buf


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    write_png(ROOT / "icon-192.png", 192, 192, paint(192, 0.0))
    write_png(ROOT / "icon-512.png", 512, 512, paint(512, 0.0))
    write_png(ROOT / "icon-maskable-512.png", 512, 512, paint(512, 0.12))


if __name__ == "__main__":
    main()
