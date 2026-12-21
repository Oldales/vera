"""The app's name as a picture, made from vera/brand.json.

  python -I make-brand.py <out-dir>

Writes to out-dir:
  made-for.txt  the name the banner shows
  banner.png    the Fire TV / Android TV banner (the icon and the name), 320 x 180

The banner for the name it was last made for is kept in branding/made/. When brand.json still has
that name it is copied; for a new name it is drawn again (needs Pillow). To keep a new name's banner
in the repository, run: python -I make-brand.py made
"""
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
NAME = json.load(open(os.path.join(HERE, "..", "brand.json"), encoding="utf-8"))["name"]
MADE = os.path.join(HERE, "made")
FILES = ["banner.png"]
# SIL Open Font License 1.1 (tv/app/src/mobile/res/raw/ofl_anton.txt)
FONT = os.path.join(HERE, "..", "..", "tv", "app", "src", "mobile", "res", "font", "anton.ttf")


def made_for(folder):
    try:
        return open(os.path.join(folder, "made-for.txt"), encoding="utf-8").read().strip()
    except OSError:
        return None


def banner(path):
    from PIL import Image, ImageDraw, ImageFont
    face = (70, 70, 75, 255)
    out = Image.new("RGBA", (320, 180), face)
    icon = Image.open(os.path.join(HERE, "icon-512.png")).convert("RGBA").resize((124, 124), Image.LANCZOS)
    out.paste(icon, (22, 28), icon)
    font_path = FONT
    room = 320 - 158 - 12   # right of the icon

    def fit(lines, size, height):
        """The largest font size (from size down) at which every line fits the room and height."""
        while size > 6:
            font = ImageFont.truetype(font_path, size)
            if max(font.getlength(l) for l in lines) <= room and size * len(lines) * 0.95 <= height:
                return font
            size -= 1
        raise SystemExit(f"{NAME}: the name doesn't fit the TV banner")

    word = NAME.upper()
    one = fit([word], 92, 160)
    lines, font = [word], one
    # a long name of several words reads better on two lines than in small letters
    if one.size < 48 and " " in word:
        words = word.split(" ")
        cut = min(range(1, len(words)), key=lambda i: abs(len(" ".join(words[:i])) - len(" ".join(words[i:]))))
        two = [" ".join(words[:cut]), " ".join(words[cut:])]
        two_font = fit(two, 92, 160)
        if two_font.size > one.size:
            lines, font = two, two_font
    draw = ImageDraw.Draw(out)
    gap = font.size * 0.95
    for i, line in enumerate(lines):
        draw.text((158, 90 + (i - (len(lines) - 1) / 2) * gap), line, font=font, fill=(255, 255, 255, 255), anchor="lm")
    out.save(path, optimize=True)


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    out = os.path.abspath(sys.argv[1] if sys.argv[1] != "made" else MADE)
    os.makedirs(out, exist_ok=True)
    if made_for(MADE) == NAME and all(os.path.exists(os.path.join(MADE, f)) for f in FILES):
        if out != MADE:
            for f in FILES + ["made-for.txt"]:
                shutil.copyfile(os.path.join(MADE, f), os.path.join(out, f))
        print(f"{NAME}: banner already made, copied")
        return
    print(f"{NAME}: new name, drawing the banner")
    banner(os.path.join(out, "banner.png"))
    with open(os.path.join(out, "made-for.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(NAME + "\n")
    print(f"{NAME}: banner made in {out}")


if __name__ == "__main__":
    main()
