#!/usr/bin/env python3
"""Generate the PWA icon set.

Run from the project root:  python3 tools/make-icons.py

Draws a water drop on a vertical blue gradient. The drop is the union of a
circle and the triangle formed by its two tangent lines from the apex above it,
which gives a clean teardrop without hand-tuning a bezier.
"""

import math
import os

from PIL import Image, ImageDraw

OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "icons")

TOP = (86, 206, 255)     # gradient start
BOTTOM = (10, 92, 165)   # gradient end
DROP = (255, 255, 255)

SS = 4  # supersampling factor for smooth edges


def gradient(size):
    """Vertical linear gradient, drawn one row at a time."""
    img = Image.new("RGB", (1, size))
    px = img.load()
    for y in range(size):
        t = y / max(size - 1, 1)
        px[0, y] = tuple(round(TOP[i] + (BOTTOM[i] - TOP[i]) * t) for i in range(3))
    return img.resize((size, size), Image.BILINEAR)


def drop_mask(size, scale):
    """Alpha mask holding the teardrop, sized to `scale` of the canvas."""
    big = size * SS
    mask = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(mask)

    height = big * scale
    cx = big / 2
    r = height * 0.315                       # bulb radius
    cy = big / 2 + height * 0.5 - r          # bulb centre
    apex_y = cy - height * 0.685             # tip
    dist = cy - apex_y

    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)

    # Tangent points from the apex to the bulb.
    tx = r * math.sqrt(dist * dist - r * r) / dist
    ty = -(r * r) / dist
    d.polygon(
        [(cx, apex_y), (cx + tx, cy + ty), (cx - tx, cy + ty)],
        fill=255,
    )

    return mask.resize((size, size), Image.LANCZOS)


def build(size, *, maskable=False):
    """Always full-bleed and fully opaque.

    iOS ignores transparency in an apple-touch-icon and composites it over
    black, so pre-rounding the corners here would put black wedges around the
    Home Screen icon. Both iOS and Android apply their own mask, and the
    maskable variant below keeps the drop inside the 80% safe zone for the
    circular crop Android may use.
    """
    img = gradient(size).convert("RGBA")
    img.paste(
        Image.new("RGBA", (size, size), DROP + (255,)),
        (0, 0),
        drop_mask(size, 0.46 if maskable else 0.60),
    )
    return img


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    targets = [
        ("icon-180.png", 180, False),
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
    ]
    for name, size, maskable in targets:
        path = os.path.join(OUT_DIR, name)
        build(size, maskable=maskable).save(path)
        print("wrote", os.path.relpath(path))


if __name__ == "__main__":
    main()
