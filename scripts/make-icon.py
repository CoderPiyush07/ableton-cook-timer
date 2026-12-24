#!/usr/bin/env python3
"""Generate assets/icon.png + icon.ico + discord-icon.png.

Dark rounded square, lime stopwatch ring. Drawn at 4x and downscaled
for clean antialiasing. discord-icon.png is 1024x1024 (Discord's
Discord app-icon size) - source image for the shared Discord
application's App Icon (General Information); the app sends that icon's
CDN URL as the Rich Presence large_image, so it shows on the card.
"""
from PIL import Image, ImageDraw
import math
import os

SS = 4  # supersampling factor


def draw(size):
    """Draw the icon at `size` px (coordinates designed on a 512 grid)."""
    S = size * SS
    k = S / 512  # scale from design grid

    def v(x):
        return x * k

    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # rounded-square background
    d.rounded_rectangle([v(16), v(16), S - v(16), S - v(16)], radius=v(110),
                        fill=(13, 15, 20, 255), outline=(38, 45, 58, 255),
                        width=max(1, round(v(6))))
    lime = (200, 255, 61, 255)
    purple = (139, 123, 255, 255)
    cx, cy, r = S // 2, S // 2 + v(36), v(150)
    # stopwatch crown + button
    d.rounded_rectangle([cx - v(52), cy - r - v(78), cx + v(52), cy - r - v(38)],
                        radius=v(18), fill=lime)
    d.rectangle([cx - v(14), cy - r - v(44), cx + v(14), cy - r + v(6)], fill=lime)
    # ring
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=lime,
              width=max(1, round(v(34))))

    def hand(angle_deg, length, width, color):
        a = math.radians(angle_deg - 90)
        ex, ey = cx + v(length) * math.cos(a), cy + v(length) * math.sin(a)
        d.line([cx, cy, ex, ey], fill=color, width=max(1, round(v(width))))
        w = v(width) / 2
        d.ellipse([ex - w, ey - w, ex + w, ey + w], fill=color)

    # hands: pointing ~12 and ~4 (cook time)
    hand(0, 96, 26, (242, 244, 248, 255))
    hand(120, 78, 26, purple)
    d.ellipse([cx - v(20), cy - v(20), cx + v(20), cy + v(20)], fill=lime)
    return img.resize((size, size), Image.LANCZOS)


out = os.path.join(os.path.dirname(__file__), "..", "assets")
os.makedirs(out, exist_ok=True)
icon = draw(512)
icon.save(os.path.join(out, "icon.png"))
icon.save(os.path.join(out, "icon.ico"),
          sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64),
                 (128, 128), (256, 256)])
draw(1024).save(os.path.join(out, "discord-icon.png"))
print("icons written (icon.png 512, discord-icon.png 1024)")
