"""Makes Vera's Android (phone + TV) and iPhone/iPad icons from the desktop logo render.

  python make-mobile-icons.py <vera-1024.png>

Writes android/res/... (launcher icons, adaptive layers) and ios/icon-1024.png here. (The TV banner and
the intro show the app's name: make-brand.py makes those.)
The logo is a red ticket on a charcoal tile; the phone/TV icons use the tile's face, with the
ticket inside Android's adaptive-icon safe zone, on the same charcoal.
"""
import os, sys
from PIL import Image, ImageDraw, ImageFilter

here = os.path.dirname(os.path.abspath(__file__))
src = Image.open(sys.argv[1]).convert("RGBA")
FACE = (70, 70, 75)

# The red ticket alone (its star shows the tile through), cut out by how red each pixel is
px = src.load()
w, h = src.size
cut = Image.new("L", src.size, 0)
cp = cut.load()
for y in range(h):
    for x in range(w):
        r, g, b, a = px[x, y]
        cp[x, y] = max(0, min(255, int((r - max(g, b) - 25) * 255 / 70))) * a // 255
box = cut.getbbox()
ticket = src.crop(box)
ticket.putalpha(cut.crop(box))


def ticket_on_face(canvas, width, transparent=False, white=False):
    """The ticket, width px wide, centred on a canvas x canvas square of FACE, with a soft shadow."""
    t = ticket.resize((width, round(width * ticket.size[1] / ticket.size[0])), Image.LANCZOS)
    out = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0) if transparent else FACE + (255,))
    pos = ((canvas - t.size[0]) // 2, (canvas - t.size[1]) // 2)
    if white:
        out.paste(Image.new("RGBA", t.size, (255, 255, 255, 255)), pos, t.getchannel("A"))
        return out
    shadow = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    shadow.paste(Image.new("RGBA", t.size, (0, 0, 0, 110)), (pos[0], pos[1] + max(1, canvas // 60)), t.getchannel("A"))
    out.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(max(1, canvas // 70))))
    out.alpha_composite(t, pos)
    return out


def save(img, *parts):
    path = os.path.join(here, *parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, optimize=True)
    print("wrote", os.path.relpath(path, here), img.size)


# Android: the legacy icon is the logo itself; the adaptive layers keep the ticket inside the 66 dp
# safe circle of the 108 dp canvas (launchers cut it to a circle, squircle or rounded square)
dens = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
fg_master = ticket_on_face(1080, 480)
mono_master = ticket_on_face(1080, 480, transparent=True, white=True)
for d, k in dens.items():
    save(src.resize((int(48 * k),) * 2, Image.LANCZOS), "android", "res", f"mipmap-{d}", "ic_launcher.png")
    save(fg_master.resize((int(108 * k),) * 2, Image.LANCZOS), "android", "res", f"mipmap-{d}", "ic_launcher_foreground.png")
    save(mono_master.resize((int(108 * k),) * 2, Image.LANCZOS), "android", "res", f"mipmap-{d}", "ic_launcher_monochrome.png")

# iPhone / iPad: one opaque 1024 icon (iOS rounds the corners itself)
save(ticket_on_face(1024, 700).convert("RGB"), "ios", "icon-1024.png")

