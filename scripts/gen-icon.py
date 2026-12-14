import struct
import zlib
from pathlib import Path


def make_png(size: int) -> bytes:
    """Generate a crisp modern deep-blue & gold Shandong Radar Shield PNG icon without external deps."""
    w = h = size
    cx = cy = (size - 1) / 2.0
    r_max = size * 0.46
    rows = []
    for y in range(h):
        row = bytearray([0])  # filter type 0
        for x in range(w):
            dx = x - cx
            dy = y - cy
            dist = (dx * dx + dy * dy) ** 0.5
            # Rounded square badge
            rx = abs(dx) / (size * 0.45)
            ry = abs(dy) / (size * 0.45)
            corner = max(rx, ry)
            in_badge = False
            if rx <= 1.0 and ry <= 1.0:
                if rx > 0.72 and ry > 0.72:
                    cdx = (rx - 0.72) / 0.28
                    cdy = (ry - 0.72) / 0.28
                    in_badge = (cdx * cdx + cdy * cdy) <= 1.0
                else:
                    in_badge = True

            if not in_badge:
                row.extend((0, 0, 0, 0))
                continue

            # Gradient deep navy/royal blue background
            t = y / max(1, h - 1)
            bg_r = int(15 + 14 * (1 - t))
            bg_g = int(52 + 46 * (1 - t))
            bg_b = int(138 + 78 * (1 - t))

            r, g, b, a = bg_r, bg_g, bg_b, 255

            # Concentric radar rings
            for ring_frac in (0.36, 0.24, 0.12):
                ring_r = size * ring_frac
                if abs(dist - ring_r) < max(1.0, size * 0.022):
                    r = int(r * 0.45 + 147 * 0.55)
                    g = int(g * 0.45 + 197 * 0.55)
                    b = int(b * 0.45 + 253 * 0.55)

            # Radar sweep wedge (top-right quadrant)
            if dx > 0 and dy < 0 and dist < size * 0.36:
                angle_ratio = (-dy) / (dx + 1e-6)
                if 0.35 < angle_ratio < 1.8:
                    r = int(r * 0.65 + 56 * 0.35)
                    g = int(g * 0.65 + 189 * 0.35)
                    b = int(b * 0.65 + 248 * 0.35)

            # Crosshair lines
            if (abs(dx) < max(0.8, size * 0.014) or abs(dy) < max(0.8, size * 0.014)) and dist < size * 0.36:
                r = int(r * 0.6 + 186 * 0.4)
                g = int(g * 0.6 + 230 * 0.4)
                b = int(b * 0.6 + 253 * 0.4)

            # Bright emerald/gold radar blip dot in upper right
            bx, by = cx + size * 0.16, cy - size * 0.14
            bdist = ((x - bx) ** 2 + (y - by) ** 2) ** 0.5
            if bdist < size * 0.075:
                r, g, b = 250, 204, 21  # golden beacon
            elif bdist < size * 0.105:
                r = int(r * 0.5 + 250 * 0.5)
                g = int(g * 0.5 + 204 * 0.5)
                b = int(b * 0.5 + 21 * 0.5)

            # Center dot
            if dist < size * 0.055:
                r, g, b = 255, 255, 255

            row.extend((r, g, b, a))
        rows.append(bytes(row))

    raw = b"".join(rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def write_ico(out_path: Path, sizes=(16, 32, 48, 64, 128, 256)):
    pngs = [make_png(s) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = []
    for s, data in zip(sizes, pngs):
        w = 0 if s >= 256 else s
        h = 0 if s >= 256 else s
        entries.append(struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(header + b"".join(entries) + b"".join(pngs))


if __name__ == "__main__":
    root = Path(r"E:\开发项目\sd-bianzhi-radar")
    write_ico(root / "build" / "icon.ico")
    (root / "build" / "icon.png").write_bytes(make_png(256))
    print("Generated build/icon.ico and build/icon.png successfully.")
