"""Draws Atrium's macOS app icon from brand/icon-source.jpg on a rounded tile."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
out = sys.argv[1]
S = 2048  # work at 2x, then downscale
src = Image.open(ROOT / 'brand' / 'icon-source.jpg').convert('RGB')
inset = int(S * 0.1)  # macOS icon grid: tile is ~80% of the canvas
tile = S - 2 * inset
art = src.resize((tile, tile), Image.LANCZOS)
mask = Image.new('L', (tile, tile), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, tile - 1, tile - 1], radius=int(tile * 0.225), fill=255)
canvas = Image.new('RGBA', (S, S), (0, 0, 0, 0))
canvas.paste(art, (inset, inset), mask)
canvas.resize((1024, 1024), Image.LANCZOS).save(out)
