"""Builds Atrium's web icons, favicon and transparent wordmark from the source images.

Run: python3 brand/make_assets.py   (writes into web/public/)
"""
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
PUB = ROOT / 'web' / 'public'
PUB.mkdir(parents=True, exist_ok=True)

icon = Image.open(ROOT / 'brand' / 'icon-source.jpg').convert('RGB')
up = icon.resize((1024, 1024), Image.LANCZOS)
for size, name in [(180, 'apple-touch-icon.png'), (192, 'icon-192.png'), (512, 'icon-512.png'),
                   (64, 'favicon-64.png'), (32, 'favicon-32.png')]:
    up.resize((size, size), Image.LANCZOS).save(PUB / name)

# Wordmark: dark ink on a light background -> ink as alpha, so the page can
# color it with CSS (mask-image) and it works in light and dark themes.
wm = Image.open(ROOT / 'brand' / 'wordmark-source.jpg').convert('L')
bg = 247  # measured background luminance
ink = ImageOps.invert(wm)  # ink bright, background ~8
alpha = ink.point(lambda v: 0 if v <= 255 - bg + 6 else min(255, int((v - (255 - bg)) * 255 / (bg - 10))))
box = alpha.getbbox()
alpha = alpha.crop(box)
pad = 4
out = Image.new('LA', (alpha.width + 2 * pad, alpha.height + 2 * pad), (0, 0))
black = Image.new('L', alpha.size, 0)
out.paste(Image.merge('LA', (black, alpha)), (pad, pad))
# upscale 2x for crisp display on retina at sidebar size
out = out.resize((out.width * 2, out.height * 2), Image.LANCZOS)
out.save(PUB / 'wordmark.png')
print('wordmark', out.size)
