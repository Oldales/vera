#!/usr/bin/env python3
"""Fetch the iPhone pictures GitHub's Mac took of a branch (.github/workflows/ios.yml) and lay them out side by side.

    python tools/ios-check.py                      this branch's last commit
    python tools/ios-check.py --branch feat/home   another branch's newest run
    python tools/ios-check.py --ref D:/shots/home  with Android's picture of the same name first

It waits for the run, saves everything under --out/<branch>, and makes sheets/<screen>.png: the same screen on the
iPhone, the small iPhone and the iPad (a draft pull request only has the iPhone). Exits 1 if the run failed. A
passed run without pictures changed nothing that is in them. Push the branch and open its pull request first: only pull
requests are built. Needs the GitHub CLI and Pillow.
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("--branch")
ap.add_argument("--repo", default="Oldales/vera")
ap.add_argument("--ref", type=Path, help="a folder of Android pictures named like the iPhone ones (home.png, film.png)")
ap.add_argument("--out", type=Path, default=Path(tempfile.gettempdir()) / "vera-ios-check")
ap.add_argument("--wait", type=int, default=60, metavar="MINUTES")
opt = ap.parse_args()

DEVICES = ["iphone", "small", "ipad"]
HEIGHT = 1100


def out(*cmd):
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    if p.returncode:
        sys.exit(f"{' '.join(cmd[:4])}: {p.stderr.strip()}")
    return p.stdout.strip()


branch = opt.branch or out("git", "rev-parse", "--abbrev-ref", "HEAD")
commit = None if opt.branch else out("git", "rev-parse", "HEAD")
if branch == "HEAD":
    sys.exit("not on a branch: say which with --branch")


def find():
    runs = json.loads(out("gh", "run", "list", "--repo", opt.repo, "--workflow", "ios.yml", "--branch", branch, "--limit", "20",
                          "--json", "databaseId,headSha,status,conclusion,url"))
    return next((r for r in runs if commit in (None, r["headSha"])), None)


end = time.time() + opt.wait * 60
said = None
while True:
    run = find()
    now = run["status"] if run else "no run yet"
    if now != said:
        print(now, run["url"] if run else f"for {branch} {commit or ''}", flush=True)
        said = now
    if now == "completed":
        break
    if time.time() > end:
        sys.exit("gave up waiting")
    time.sleep(20)

folder = opt.out / re.sub(r"[^\w.-]+", "-", branch)
shots = folder / "lab"
shutil.rmtree(shots, ignore_errors=True)
shutil.rmtree(folder / "got", ignore_errors=True)
got = subprocess.run(["gh", "run", "download", str(run["databaseId"]), "--repo", opt.repo, "--pattern", "iphone-lab-*", "--dir", str(folder / "got")],
                     capture_output=True, text=True, encoding="utf-8")
SAME = "success, and no pictures: they're the same as main's, nothing in them has changed"
if got.returncode and run["conclusion"] == "success":
    # (it left nothing at all: it needed no Mac. Pictures GitHub has thrown away since would still be counted)
    if out("gh", "api", f"repos/{opt.repo}/actions/runs/{run['databaseId']}/artifacts", "--jq", ".total_count") == "0":
        print(SAME)
        sys.exit()
if got.returncode:
    sys.exit(f"{run['conclusion']}, and no pictures: {got.stderr.strip()}")
# (one folder per device's Mac: joined, over the ones kept from before)
for part in sorted((folder / "got").iterdir(), key=lambda part: part.name != "iphone-lab-kept"):
    shutil.copytree(part, shots, dirs_exist_ok=True)
shutil.rmtree(folder / "got")

# (lab.sh fails when it should have taken some)
if run["conclusion"] == "success" and not any(shots.glob("*/*.png")):
    print(SAME)
    sys.exit()

from PIL import Image, ImageDraw  # noqa: E402 (only once there's something to lay out)

sheets = folder / "sheets"
shutil.rmtree(sheets, ignore_errors=True)
sheets.mkdir()
names = sorted({p.stem for d in DEVICES for p in (shots / d).glob("*.png")})
for name in names:
    found = [("android", opt.ref / f"{name}.png")] if opt.ref else []
    found += [(d, shots / d / f"{name}.png") for d in DEVICES]
    pictures = []
    for label, path in found:
        if path.exists():
            image = Image.open(path).convert("RGB")
            pictures.append((label, image.resize((round(image.width * HEIGHT / image.height), HEIGHT))))
    sheet = Image.new("RGB", (sum(i.width + 20 for _, i in pictures) + 20, HEIGHT + 50), "#303030")
    x = 20
    for label, image in pictures:
        ImageDraw.Draw(sheet).text((x, 12), f"{name}: {label}", fill="white", font_size=20)
        sheet.paste(image, (x, 40))
        x += image.width + 20
    sheet.save(sheets / f"{name}.png")

devices = [d for d in DEVICES if any((shots / d).glob("*.png"))]
print(f"{run['conclusion']} for {run['headSha'][:7]}: {len(names)} screens on {', '.join(devices) or 'no device'} in {sheets}")
if (shots / "motion.mp4").exists():
    print(f"clip: {shots / 'motion.mp4'}")
sys.exit(run["conclusion"] != "success" or not names)
