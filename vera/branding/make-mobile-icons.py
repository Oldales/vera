"""Generates Vera's default app icons across Desktop, Android, iOS, and Discord.

  python3 vera/branding/make-mobile-icons.py

Renders vera/branding/ticket-icon.svg (1536x1536 adaptive canvas, native 1024x1024
center viewport) using ImageMagick (`magick`) and writes:
  tv/app/src/main/res/drawable-xxxhdpi/ic_ticket_amber_charcoal_art.webp (432x432)
  tv/app/src/mobile/res/mipmap-xxxhdpi/ic_luminous_lumi.png (192x192 Luminous Lumi in the Beam)
  tv/app/src/mobile/res/mipmap-xxxhdpi/ic_lumi.png (192x192 Wick-Porcelain Lumi v10)
  vera/branding/icon.png, icon-512.png, icon-256.png, icon.ico
  vera/branding/ios/icon-1024.png
  vera/branding/android/res/mipmap-{mdpi..xxxhdpi}/ic_launcher.png
and syncs them into:
  app/images/icon.{png,ico,icns}, icon-{256,512}.png, presence/{logo,play,pause,browse}.png
  ios/Dxbi/Assets.xcassets/AppIcon.appiconset/icon-1024.png
  tv/app/src/main/res/mipmap-{mdpi..xxxhdpi}/ic_launcher.png

After updating icons, redraw the TV banner with:
  python3 -I vera/branding/make-brand.py vera/branding/made --force
  cp vera/branding/made/banner.png tv/app/src/main/res/drawable/banner.png
"""
import os
import shutil
import struct
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
TICKET_SVG = os.path.join(HERE, "ticket-icon.svg")

# Center 72dp mask of the 1536px (108dp) adaptive canvas -> exact 1024x1024 (zero upscaling).
ADAPTIVE_CROP = "1024x1024+256+256"

ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
ICNS_ENTRIES = [
    (b"ic07", 128),
    (b"ic08", 256),
    (b"ic09", 512),
    (b"ic10", 1024),
    (b"ic11", 32),
    (b"ic12", 64),
    (b"ic13", 256),
    (b"ic14", 512),
]
ANDROID_DENSITIES = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}

# Wick-Porcelain Lumi v10 (matches tv/app/src/mobile/res/drawable/ic_lumi_foreground.xml & vera_splash_lumi.xml)
LUMI_V10_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72" width="192" height="192">
  <defs>
    <clipPath id="tile"><rect x="18" y="18" width="72" height="72" rx="13.1"/></clipPath>
    <linearGradient id="base-shadow" gradientUnits="userSpaceOnUse" x1="0" y1="-39" x2="0" y2="2">
      <stop offset="0" stop-color="#7B654F" stop-opacity="0"/>
      <stop offset="0.72" stop-color="#7B654F" stop-opacity="0.10"/>
      <stop offset="1" stop-color="#7B654F" stop-opacity="0.247"/>
    </linearGradient>
    <radialGradient id="wick-tint" gradientUnits="userSpaceOnUse" cx="13" cy="-81" r="16">
      <stop offset="0" stop-color="#E5A93C" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#E5A93C" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <g clip-path="url(#tile)">
    <rect x="0" y="0" width="108" height="108" fill="#09090B"/>
    <g transform="translate(54 78) scale(0.35)">
      <path fill="#F4F1EA" d="M-68 -9 C-66 -37 -49 -59 -23 -64 C-10 -66 4 -73 10 -80 Q14 -84 14 -79 Q14 -70 7 -66 C43 -64 65 -40 68 -10 Q69 -1 59 -1 Q0 2 -59 -1 Q-69 -1 -68 -9Z"/>
      <path fill="url(#base-shadow)" d="M-68 -9 C-66 -37 -49 -59 -23 -64 C-10 -66 4 -73 10 -80 Q14 -84 14 -79 Q14 -70 7 -66 C43 -64 65 -40 68 -10 Q69 -1 59 -1 Q0 2 -59 -1 Q-69 -1 -68 -9Z"/>
      <path fill="url(#wick-tint)" d="M-68 -9 C-66 -37 -49 -59 -23 -64 C-10 -66 4 -73 10 -80 Q14 -84 14 -79 Q14 -70 7 -66 C43 -64 65 -40 68 -10 Q69 -1 59 -1 Q0 2 -59 -1 Q-69 -1 -68 -9Z"/>
      <g transform="translate(0 -33)">
        <circle cx="-25" cy="0" r="8.35" fill="#0E0E12"/>
        <circle cx="25" cy="0" r="8.35" fill="#0E0E12"/>
        <path fill="none" stroke="#0E0E12" stroke-linecap="round" stroke-width="4.25" d="M-8.2 6.4 C-4.428 14.3 4.428 14.4 8.2 5.65"/>
      </g>
      <g transform="translate(9.673904 -116.645687) rotate(-6) scale(0.86)">
        <path fill="#E5A93C" d="M-1.9 -34 Q0 -40 1.9 -34 C7 -12 11 -8 31 -2 Q37 0 31 2 C11 8 7 12 1.9 34 Q0 40 -1.9 34 C-7 12 -11 8 -31 2 Q-37 0 -31 -2 C-11 -8 -7 -12 -1.9 -34Z"/>
      </g>
    </g>
  </g>
</svg>
"""


# Luminous Lumi in the Tungsten Beam (matches tv/app/src/mobile/res/drawable/ic_luminous_lumi_foreground.xml)
LUMINOUS_LUMI_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72" width="192" height="192">
  <defs>
    <clipPath id="tile"><rect x="18" y="18" width="72" height="72" rx="13.1"/></clipPath>
    <linearGradient id="cone-grad" gradientUnits="userSpaceOnUse" x1="54" y1="0" x2="54" y2="78">
      <stop offset="0" stop-color="#FFF6DA"/>
      <stop offset="0.52" stop-color="#E5A93C"/>
      <stop offset="1" stop-color="#DF863A"/>
    </linearGradient>
    <linearGradient id="beam-grad" gradientUnits="userSpaceOnUse" x1="54" y1="0" x2="54" y2="76">
      <stop offset="0" stop-color="#FFF6DA"/>
      <stop offset="0.5" stop-color="#E5A93C"/>
      <stop offset="1" stop-color="#DF863A"/>
    </linearGradient>
    <radialGradient id="dome-grad" gradientUnits="userSpaceOnUse" cx="54" cy="62" r="42">
      <stop offset="0" stop-color="#F2ECE2"/>
      <stop offset="0.54" stop-color="#C9C0B4"/>
      <stop offset="1" stop-color="#7D756C"/>
    </radialGradient>
  </defs>
  <g clip-path="url(#tile)">
    <rect x="0" y="0" width="108" height="108" fill="#09090B"/>
    <path fill="url(#cone-grad)" fill-opacity="0.22" d="M34,0 L74,0 L84,78 L24,78 Z"/>
    <path fill="url(#beam-grad)" d="M40,0 L68,0 L76,76 L32,76 Z"/>
    <path fill="#FFF7DF" fill-opacity="0.36" d="M46,0 L62,0 L66,72 L42,72 Z"/>
    <path fill="none" stroke="#E5B567" stroke-opacity="0.78" stroke-linecap="round" stroke-width="1.2" d="M28,28 L35,32 M24,39 L33,41 M26,53 L34,49 M80,29 L73,33 M84,40 L75,42 M82,53 L74,49"/>
    <path fill="#E5B567" d="M29,57 Q30,60.5 33.5,61.5 Q30,62.5 29,66 Q28,62.5 24.5,61.5 Q28,60.5 29,57 Z"/>
    <path fill="none" stroke="#E5B567" stroke-linecap="round" stroke-width="1.15" d="M80,58 L80,64 M77,61 L83,61"/>
    <path fill="url(#dome-grad)" d="M18,108 C20,73 33,57 54,57 C75,57 88,73 90,108 Z"/>
    <path fill="none" stroke="#FFF2CC" stroke-opacity="0.86" stroke-linecap="round" stroke-width="1.4" d="M33,64 C39,58.5 46,57 54,57 C62,57 69,58.5 75,64"/>
    <circle cx="37" cy="72" r="5.2" fill="#0E0E12"/>
    <circle cx="37.8" cy="69.8" r="1.7" fill="#FFF8EB"/>
    <circle cx="39.0" cy="74.0" r="1.1" fill="#FFF8EB"/>
    <circle cx="71" cy="70.5" r="5.2" fill="#0E0E12"/>
    <circle cx="70.4" cy="68.3" r="1.7" fill="#FFF8EB"/>
    <circle cx="72.8" cy="72.3" r="1.1" fill="#FFF8EB"/>
    <ellipse cx="30.5" cy="79.5" rx="3.0" ry="1.8" fill="#E68A7E" fill-opacity="0.84"/>
    <ellipse cx="77.5" cy="77.5" rx="3.0" ry="1.8" fill="#E68A7E" fill-opacity="0.84"/>
    <path fill="#191416" d="M47,73.2 C47,70.6 50.2,70 53.6,71.1 C57.1,69.8 60.6,70.4 60.9,72.9 C61.2,76.7 58.1,79.2 54,79.2 C49.9,79.2 46.8,76.9 47,73.2 Z"/>
    <path fill="#E68A7E" d="M49.2,76.9 C50.8,74.8 57.2,74.8 58.9,76.7 C57.6,78.6 55.9,79.2 54,79.2 C52,79.2 50.2,78.4 49.2,76.9 Z"/>
  </g>
</svg>
"""


# Wick-Porcelain Lumi v10 transparent mark for TV banner (matches vera_splash_lumi.xml & vera-social-preview.png)
LUMI_BANNER_MARK_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="-74 -154 148 160" width="512" height="554">
  <defs>
    <linearGradient id="base-shadow" gradientUnits="userSpaceOnUse" x1="0" y1="-39" x2="0" y2="2">
      <stop offset="0" stop-color="#7B654F" stop-opacity="0"/>
      <stop offset="0.72" stop-color="#7B654F" stop-opacity="0.10"/>
      <stop offset="1" stop-color="#7B654F" stop-opacity="0.247"/>
    </linearGradient>
    <radialGradient id="wick-tint" gradientUnits="userSpaceOnUse" cx="13" cy="-81" r="16">
      <stop offset="0" stop-color="#E5A93C" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#E5A93C" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <path fill="#F4F1EA" d="M-68 -9 C-66 -37 -49 -59 -23 -64 C-10 -66 4 -73 10 -80 Q14 -84 14 -79 Q14 -70 7 -66 C43 -64 65 -40 68 -10 Q69 -1 59 -1 Q0 2 -59 -1 Q-69 -1 -68 -9Z"/>
  <path fill="url(#base-shadow)" d="M-68 -9 C-66 -37 -49 -59 -23 -64 C-10 -66 4 -73 10 -80 Q14 -84 14 -79 Q14 -70 7 -66 C43 -64 65 -40 68 -10 Q69 -1 59 -1 Q0 2 -59 -1 Q-69 -1 -68 -9Z"/>
  <path fill="url(#wick-tint)" d="M-68 -9 C-66 -37 -49 -59 -23 -64 C-10 -66 4 -73 10 -80 Q14 -84 14 -79 Q14 -70 7 -66 C43 -64 65 -40 68 -10 Q69 -1 59 -1 Q0 2 -59 -1 Q-69 -1 -68 -9Z"/>
  <g transform="translate(0 -33)">
    <circle cx="-25" cy="0" r="8.35" fill="#0E0E12"/>
    <circle cx="25" cy="0" r="8.35" fill="#0E0E12"/>
    <path fill="none" stroke="#0E0E12" stroke-linecap="round" stroke-width="4.25" d="M-8.2 6.4 C-4.428 14.3 4.428 14.4 8.2 5.65"/>
  </g>
  <g transform="translate(9.673904 -116.645687) rotate(-6) scale(0.86)">
    <path fill="#E5A93C" d="M-1.9 -34 Q0 -40 1.9 -34 C7 -12 11 -8 31 -2 Q37 0 31 2 C11 8 7 12 1.9 34 Q0 40 -1.9 34 C-7 12 -11 8 -31 2 Q-37 0 -31 -2 C-11 -8 -7 -12 -1.9 -34Z"/>
  </g>
</svg>
"""


def run(cmd):
    subprocess.run(cmd, check=True)


def render_square_rgb(square_1024, size, out_path):
    """Render full-bleed opaque RGB PNG (used by iOS AppIcon and Discord Rich Presence)."""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    cmd = ["magick", square_1024]
    if size != 1024:
        cmd += ["-filter", "Lanczos", "-resize", f"{size}x{size}!"]
    cmd += ["-background", "#09090B", "-alpha", "remove", "-alpha", "off", "-strip", f"PNG24:{out_path}"]
    run(cmd)
    print("wrote", os.path.relpath(out_path, ROOT), f"{size}x{size} RGB")


def build_rounded_master(square_1024, tmp_dir, border=True, inset=0.0):
    """Build a 1024x1024 rounded-square RGBA master (18.2% corner radius, optional subtle darkroom rim)."""
    pad = round(inset * 1024)
    box = 1024 - 2 * pad
    rx = round(box * 0.182, 2)
    resized = os.path.join(tmp_dir, f"box_{box}.png")
    if box == 1024:
        shutil.copyfile(square_1024, resized)
    else:
        run(["magick", square_1024, "-filter", "Lanczos", "-resize", f"{box}x{box}!", f"PNG32:{resized}"])

    mask = os.path.join(tmp_dir, f"mask_{box}.png")
    run([
        "magick", "-size", f"{box}x{box}", "xc:black",
        "-fill", "white", "-draw", f"roundrectangle 0,0 {box - 1},{box - 1} {rx},{rx}",
        "-alpha", "off", mask,
    ])

    masked = os.path.join(tmp_dir, f"masked_{box}.png")
    run([
        "magick", resized, mask,
        "-alpha", "off", "-compose", "CopyOpacity", "-composite",
        f"PNG32:{masked}",
    ])

    out = os.path.join(tmp_dir, f"master_{int(border)}_{pad}.png")
    if pad > 0:
        run([
            "magick", "-size", "1024x1024", "xc:none",
            masked, "-geometry", f"+{pad}+{pad}", "-compose", "Over", "-composite",
            f"PNG32:{out}",
        ])
    else:
        shutil.copyfile(masked, out)

    if border:
        sw = 8.0
        half = sw / 2.0
        rim_svg = os.path.join(tmp_dir, f"rim_{pad}.svg")
        with open(rim_svg, "w", encoding="utf-8") as f:
            f.write(
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">\n'
                '  <defs><linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">'
                '<stop offset="0" stop-color="#FFFFFF" stop-opacity="0.18"/>'
                '<stop offset="0.5" stop-color="#FFFFFF" stop-opacity="0.08"/>'
                '<stop offset="1" stop-color="#FFFFFF" stop-opacity="0.05"/>'
                '</linearGradient></defs>\n'
                f'  <rect x="{pad + half:.2f}" y="{pad + half:.2f}" width="{box - sw:.2f}" height="{box - sw:.2f}" '
                f'rx="{max(0.0, rx - half):.2f}" fill="none" stroke="url(#rim)" stroke-width="{sw}"/>\n'
                '</svg>\n'
            )
        rim_png = os.path.join(tmp_dir, f"rim_{pad}.png")
        run(["magick", "-background", "none", rim_svg, f"PNG32:{rim_png}"])
        run(["magick", out, rim_png, "-compose", "Over", "-composite", "-strip", f"PNG32:{out}"])
    return out


def resize_rgba(master_path, size, out_path):
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    if size == 1024:
        run(["magick", master_path, "-strip", f"PNG32:{out_path}"])
    else:
        run(["magick", master_path, "-filter", "Lanczos", "-resize", f"{size}x{size}!", "-strip", f"PNG32:{out_path}"])
    print("wrote", os.path.relpath(out_path, ROOT), f"{size}x{size} RGBA")


def write_ico(size_pngs, out_path):
    """Write a multi-size Windows .ico containing PNG-compressed 32-bit RGBA entries."""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    header = struct.pack("<HHH", 0, 1, len(size_pngs))
    offset = 6 + 16 * len(size_pngs)
    entries = []
    blobs = []
    for size, png_bytes in size_pngs:
        dim = 0 if size >= 256 else size
        entries.append(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png_bytes), offset))
        blobs.append(png_bytes)
        offset += len(png_bytes)
    with open(out_path, "wb") as f:
        f.write(header)
        for e in entries:
            f.write(e)
        for b in blobs:
            f.write(b)
    print("wrote", os.path.relpath(out_path, ROOT), f"({len(size_pngs)} sizes)")


def write_icns(type_pngs, out_path):
    """Write a macOS .icns container with TOC + PNG icon chunks."""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    chunks = []
    toc_entries = []
    for ostype, png_bytes in type_pngs:
        chunk_len = 8 + len(png_bytes)
        chunks.append(ostype + struct.pack(">I", chunk_len) + png_bytes)
        toc_entries.append(ostype + struct.pack(">I", chunk_len))
    toc_body = b"".join(toc_entries)
    toc_chunk = b"TOC " + struct.pack(">I", 8 + len(toc_body)) + toc_body
    body = toc_chunk + b"".join(chunks)
    with open(out_path, "wb") as f:
        f.write(b"icns" + struct.pack(">I", 8 + len(body)) + body)
    print("wrote", os.path.relpath(out_path, ROOT), f"({len(type_pngs)} entries)")


def copy_file(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copyfile(src, dst)
    print("copied", os.path.relpath(dst, ROOT))


def require_rsvg():
    out = subprocess.check_output(["magick", "-list", "format"], text=True, stderr=subprocess.STDOUT)
    if "RSVG" not in out:
        raise SystemExit("ImageMagick must be built with librsvg (RSVG) to render SVG paper grain and shadows")


def main():
    require_rsvg()
    with tempfile.TemporaryDirectory() as tmp:
        # 1. Render full 1536x1536 adaptive canvas once from ticket-icon.svg
        adaptive_1536 = os.path.join(tmp, "adaptive-1536.png")
        run(["magick", "-background", "#09090B", TICKET_SVG, "-strip", f"PNG24:{adaptive_1536}"])

        # Android adaptive background (432x432 xxxhdpi WebP, downsampled from 1536px)
        android_art = os.path.join(ROOT, "tv", "app", "src", "main", "res", "drawable-xxxhdpi", "ic_ticket_amber_charcoal_art.webp")
        os.makedirs(os.path.dirname(android_art), exist_ok=True)
        run(["magick", adaptive_1536, "-filter", "Lanczos", "-resize", "432x432!", "-quality", "96", android_art])
        print("wrote", os.path.relpath(android_art, ROOT), "432x432 WebP")

        # Native 1024x1024 center viewport (zero upscaling)
        square_1024 = os.path.join(tmp, "square-1024.png")
        run(["magick", adaptive_1536, "-crop", ADAPTIVE_CROP, "+repage", "-strip", f"PNG24:{square_1024}"])

        desktop_master = build_rounded_master(square_1024, tmp, border=True, inset=0.0)
        macos_master = build_rounded_master(square_1024, tmp, border=True, inset=0.08)
        android_master = build_rounded_master(square_1024, tmp, border=False, inset=0.0)

        # Desktop PNGs (1024, 512, 256)
        icon_1024 = os.path.join(HERE, "icon.png")
        icon_512 = os.path.join(HERE, "icon-512.png")
        icon_256 = os.path.join(HERE, "icon-256.png")
        resize_rgba(desktop_master, 1024, icon_1024)
        resize_rgba(desktop_master, 512, icon_512)
        resize_rgba(desktop_master, 256, icon_256)

        # Windows multi-size .ico
        ico_pngs = []
        for sz in ICO_SIZES:
            p = os.path.join(tmp, f"ico-{sz}.png")
            resize_rgba(desktop_master, sz, p)
            ico_pngs.append((sz, open(p, "rb").read()))
        icon_ico = os.path.join(HERE, "icon.ico")
        write_ico(ico_pngs, icon_ico)

        # macOS .icns
        mac_cache = {}
        icns_chunks = []
        for ostype, sz in ICNS_ENTRIES:
            if sz not in mac_cache:
                p = os.path.join(tmp, f"mac-{sz}.png")
                resize_rgba(macos_master, sz, p)
                mac_cache[sz] = open(p, "rb").read()
            icns_chunks.append((ostype, mac_cache[sz]))
        write_icns(icns_chunks, os.path.join(ROOT, "app", "images", "icon.icns"))

        # Sync desktop icons to app/images/
        copy_file(icon_1024, os.path.join(ROOT, "app", "images", "icon.png"))
        copy_file(icon_512, os.path.join(ROOT, "app", "images", "icon-512.png"))
        copy_file(icon_256, os.path.join(ROOT, "app", "images", "icon-256.png"))
        copy_file(icon_ico, os.path.join(ROOT, "app", "images", "icon.ico"))

        # Discord Rich Presence logo (512x512 opaque square RGB; Discord applies its own corner mask)
        render_square_rgb(square_1024, 512, os.path.join(ROOT, "app", "images", "presence", "logo.png"))

        # Discord Rich Presence status badges (256x256 RGBA: #E5A93C Cinema Amber circle + #09090B glyph)
        presence_svgs = {
            "play": (
                '<circle cx="128" cy="128" r="124" fill="#E5A93C"/>'
                '<path d="M98 72 L188 128 L98 184 Z" fill="#09090B"/>'
            ),
            "pause": (
                '<circle cx="128" cy="128" r="124" fill="#E5A93C"/>'
                '<rect x="82" y="72" width="32" height="112" rx="8" fill="#09090B"/>'
                '<rect x="142" y="72" width="32" height="112" rx="8" fill="#09090B"/>'
            ),
            "browse": (
                '<circle cx="128" cy="128" r="124" fill="#E5A93C"/>'
                '<rect x="76" y="82" width="104" height="18" rx="9" fill="#09090B"/>'
                '<rect x="76" y="119" width="104" height="18" rx="9" fill="#09090B"/>'
                '<rect x="76" y="156" width="104" height="18" rx="9" fill="#09090B"/>'
            ),
        }
        for name, inner in presence_svgs.items():
            svg_p = os.path.join(tmp, f"presence-{name}.svg")
            with open(svg_p, "w", encoding="utf-8") as f:
                f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">{inner}</svg>\n')
            dst = os.path.join(ROOT, "app", "images", "presence", f"{name}.png")
            run(["magick", "-background", "none", svg_p, "-strip", f"PNG32:{dst}"])
            print("wrote", os.path.relpath(dst, ROOT), "256x256 RGBA")

        # iOS AppIcon (1024x1024 opaque square RGB; iOS applies its own squircle mask)
        ios_icon = os.path.join(HERE, "ios", "icon-1024.png")
        render_square_rgb(square_1024, 1024, ios_icon)
        copy_file(ios_icon, os.path.join(ROOT, "ios", "Dxbi", "Assets.xcassets", "AppIcon.appiconset", "icon-1024.png"))

        # Android legacy mipmap icons (adaptive layers live in tv/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml)
        for density, sz in ANDROID_DENSITIES.items():
            brand_dst = os.path.join(HERE, "android", "res", f"mipmap-{density}", "ic_launcher.png")
            tv_dst = os.path.join(ROOT, "tv", "app", "src", "main", "res", f"mipmap-{density}", "ic_launcher.png")
            resize_rgba(android_master, sz, brand_dst)
            copy_file(brand_dst, tv_dst)

        # Android alternate Lumi legacy icons (Luminous Lumi in the Beam & Wick-Porcelain Lumi v10)
        for svg_name, svg_body, png_name in [
            ("luminous-lumi.svg", LUMINOUS_LUMI_SVG, "ic_luminous_lumi.png"),
            ("lumi-v10.svg", LUMI_V10_SVG, "ic_lumi.png"),
        ]:
            lumi_svg_p = os.path.join(tmp, svg_name)
            with open(lumi_svg_p, "w", encoding="utf-8") as f:
                f.write(svg_body)
            lumi_dst = os.path.join(ROOT, "tv", "app", "src", "mobile", "res", "mipmap-xxxhdpi", png_name)
            os.makedirs(os.path.dirname(lumi_dst), exist_ok=True)
            run(["magick", "-background", "none", lumi_svg_p, "-strip", f"PNG32:{lumi_dst}"])
            print("wrote", os.path.relpath(lumi_dst, ROOT), "192x192 RGBA")

        # Transparent Wick-Porcelain Lumi v10 mark for the TV banner (make-brand.py)
        mark_svg_p = os.path.join(tmp, "lumi-banner-mark.svg")
        with open(mark_svg_p, "w", encoding="utf-8") as f:
            f.write(LUMI_BANNER_MARK_SVG)
        mark_dst = os.path.join(HERE, "lumi-banner-mark.png")
        run(["magick", "-background", "none", mark_svg_p, "-strip", f"PNG32:{mark_dst}"])
        print("wrote", os.path.relpath(mark_dst, ROOT), "512x554 RGBA")

    print("note: redraw TV banner if icon changed: python3 -I vera/branding/make-brand.py vera/branding/made --force && cp vera/branding/made/banner.png tv/app/src/main/res/drawable/banner.png")


if __name__ == "__main__":
    main()
