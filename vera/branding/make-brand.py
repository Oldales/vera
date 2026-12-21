"""The app's name as a picture, made from vera/brand.json.

  python -I make-brand.py <out-dir> [--force]

Writes to out-dir:
  made-for.txt  the name the banner shows
  banner.png    the Fire TV / Android TV banner (Wick-Porcelain Lumi and wordmark), 320 x 180

The banner for the name it was last made for is kept in branding/made/. When brand.json still has
that name it is copied unless --force is passed; for a new name it is drawn again (needs Pillow).
To keep a new name's banner in the repository, run: python -I make-brand.py made
"""
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
NAME = json.load(open(os.path.join(HERE, "..", "brand.json"), encoding="utf-8"))["name"]
MADE = os.path.join(HERE, "made")
FILES = ["banner.png"]
# SIL Open Font License 1.1 (tv/app/src/mobile/res/raw/ofl_bricolage_grotesque.txt)
FONT = os.path.join(HERE, "..", "..", "tv", "app", "src", "mobile", "res", "font", "bricolage_grotesque_700.ttf")
MARK = os.path.join(HERE, "lumi-banner-mark.png")

# Projection Darkroom brand tokens (DESIGN.md & vera-social-preview.png)
GROUND = (9, 9, 11, 255)      # #09090B Neutral Film Charcoal
IVORY = (244, 241, 234, 255)  # #F4F1EA Silver-Screen Ivory
AMBER = (229, 169, 60, 255)   # #E5A93C Cinema Amber


def made_for(folder):
    try:
        return open(os.path.join(folder, "made-for.txt"), encoding="utf-8").read().strip()
    except OSError:
        return None


def banner(path):
    from PIL import Image, ImageDraw, ImageFont

    # Render at 2x and downsample with LANCZOS for crisp edges on the 320x180 TV banner.
    scale = 2
    w, h = 320 * scale, 180 * scale
    out = Image.new("RGBA", (w, h), GROUND)

    # Wick-Porcelain Lumi floating directly on #09090B (matching vera-social-preview.png)
    mark_src = Image.open(MARK).convert("RGBA")
    mark_h = 108 * scale
    mark_w = round(mark_h * mark_src.size[0] / mark_src.size[1])
    mark = mark_src.resize((mark_w, mark_h), Image.LANCZOS)

    gap_x = 18 * scale
    margin_x = 24 * scale
    room = w - (margin_x * 2 + mark_w + gap_x)
    height_limit = 126 * scale
    has_dot = not NAME.endswith(".")

    def dot_metrics(font):
        # Small circular Cinema Amber tungsten dot sitting on the baseline (matching vera-social-preview.png)
        r = max(3 * scale, round(font.size * 0.088))
        pad = max(2 * scale, round(font.size * 0.045))
        return r, pad

    def line_width(font, text, dot=False):
        base = font.getlength(text)
        if not dot:
            return base
        r, pad = dot_metrics(font)
        return base + pad + 2 * r

    def fit(lines, max_size):
        size = max_size
        while size > 12:
            font = ImageFont.truetype(FONT, size)
            widest = max(line_width(font, line, dot=(has_dot and i == len(lines) - 1)) for i, line in enumerate(lines))
            total_h = size * len(lines) * 1.08
            if widest <= room and total_h <= height_limit:
                return font
            size -= 1
        raise SystemExit(f"{NAME}: the name doesn't fit the TV banner")

    one = fit([NAME], 58 * scale)
    lines, font = [NAME], one
    # A long multi-word name reads better on two lines than in small letters.
    if one.size < 34 * scale and " " in NAME:
        words = NAME.split(" ")
        cut = min(range(1, len(words)), key=lambda i: abs(len(" ".join(words[:i])) - len(" ".join(words[i:]))))
        two = [" ".join(words[:cut]), " ".join(words[cut:])]
        two_font = fit(two, 58 * scale)
        if two_font.size > one.size:
            lines, font = two, two_font

    # Horizontally center the entire [Lumi + gap + wordmark] lockup cleanly on the 320x180 canvas
    widest_text = max(line_width(font, line, dot=(has_dot and i == len(lines) - 1)) for i, line in enumerate(lines))
    total_w = mark_w + gap_x + widest_text
    start_x = round((w - total_w) / 2.0)
    mark_y = round((h - mark_h) / 2.0) - 2 * scale
    out.alpha_composite(mark, (start_x, mark_y))

    text_x = start_x + mark_w + gap_x
    draw = ImageDraw.Draw(out)
    gap_y = font.size * 1.08
    bbox = draw.textbbox((0, 0), lines[0], font=font, anchor="ls")
    mid_offset = -(bbox[1] + bbox[3]) / 2.0

    for i, line in enumerate(lines):
        cy = h / 2.0 + (i - (len(lines) - 1) / 2.0) * gap_y
        baseline_y = cy + mid_offset
        draw.text((text_x, baseline_y), line, font=font, fill=IVORY, anchor="ls")
        if has_dot and i == len(lines) - 1:
            r, pad = dot_metrics(font)
            cx = text_x + font.getlength(line) + pad + r
            dot_cy = baseline_y - r
            draw.ellipse((cx - r, dot_cy - r, cx + r, dot_cy + r), fill=AMBER)

    out = out.resize((320, 180), Image.LANCZOS)
    out.save(path, optimize=True)


def main():
    args = [a for a in sys.argv[1:] if a != "--force"]
    force = "--force" in sys.argv[1:]
    if len(args) != 1:
        sys.exit(__doc__)
    out = os.path.abspath(args[0] if args[0] != "made" else MADE)
    os.makedirs(out, exist_ok=True)
    if not force and made_for(MADE) == NAME and all(os.path.exists(os.path.join(MADE, f)) for f in FILES):
        if out != MADE:
            for f in FILES + ["made-for.txt"]:
                shutil.copyfile(os.path.join(MADE, f), os.path.join(out, f))
        print(f"{NAME}: banner already made, copied")
        return
    print(f"{NAME}: drawing the banner")
    banner(os.path.join(out, "banner.png"))
    with open(os.path.join(out, "made-for.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(NAME + "\n")
    print(f"{NAME}: banner made in {out}")


if __name__ == "__main__":
    main()
