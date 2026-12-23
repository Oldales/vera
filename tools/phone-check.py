#!/usr/bin/env python3
"""Open titles in the dev phone app on an emulator and say, per title, whether the page came up.

    python tools/phone-check.py --device <agent-device.cmd> "Hacks" "Sicario" "Arrival"

One app start covers every title. Each step waits for the label it needs, so nothing sleeps for a fixed time. Titles
are opened only through Search -> More Info, and Play is never tapped: the dev app is on a real account.

It prints one line per title, saves a picture of each page plus sheet.png with all of them side by side, and exits 1 if
a title failed, the app crashed or the player opened.

    --again      open every title a second time after Back
    --restart    restart the app once, then open every title again (pages kept from the last run)
    --streams    open Streams on each page too, and close it
    --sideways   take a second picture of each page turned sideways
    --record     save a clip of each opening and print when the page stopped moving (needs ffmpeg and numpy)
    --install    install this APK first

<agent-device.cmd> is the command T3 Code's device_open returns; VERA_DEVICE_CMD works too. Needs Pillow.
Don't run it while Gradle builds: the emulator gets so slow that Android says the app isn't responding.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

PKG = "com.oldales.vera.dev"
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("titles", nargs="+", metavar="title", help="as the top result names it, or 'typed words=Top Result Name'")
ap.add_argument("--device", default=os.environ.get("VERA_DEVICE_CMD"))
ap.add_argument("--serial", default="emulator-5554")
ap.add_argument("--avd", default="vera-phone", help="refuse any other emulator (default: %(default)s)")
ap.add_argument("--profile", default="test")
ap.add_argument("--out", type=Path, default=Path(tempfile.gettempdir()) / "vera-phone-check")
ap.add_argument("--install", metavar="APK")
for flag in ("again", "restart", "streams", "sideways", "record"):
    ap.add_argument("--" + flag, action="store_true")
opt = ap.parse_args()

sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or r"D:\Android\Sdk"
ADB = str(Path(sdk) / "platform-tools" / ("adb.exe" if os.name == "nt" else "adb"))


class Lost(Exception):
    """A step didn't find what it needed."""


def run(cmd, timeout=120):
    # In the output folder, because "record stop" saves its clip in the folder it runs in.
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                         cwd=opt.out)
    try:
        out, err = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        if os.name == "nt":   # the .cmd starts another program, which would live on
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
        p.kill()
        raise Lost("no answer in %d s: %s" % (timeout, " ".join(map(str, cmd[1:4])))) from None
    return subprocess.CompletedProcess(cmd, p.returncode, out, err)


def adb(*args, timeout=60, must=False):
    r = run([ADB, "-s", opt.serial, *args], timeout)
    if must and r.returncode:
        raise Lost("adb %s failed: %s" % (" ".join(args)[:60], (r.stderr or r.stdout).strip()[:200]))
    return r.stdout


def device(*args):
    r = run([opt.device, *args])
    if r.returncode:
        raise Lost((r.stderr or r.stdout).strip().split("\n")[0][:300])
    return r.stdout


def step(command, **given):
    return {"command": command, "input": given}


def label(name):
    return 'label="%s"' % name.replace("\\", "\\\\").replace('"', '\\"')


def wait(selector, seconds=20):
    return step("wait", selector=selector, timeoutMs=seconds * 1000)


def press(selector):
    return step("press", selector=selector)


BACK = step("back", mode="system")
STILL = step("wait", stable=True, quietMs=400, timeoutMs=6000)


def batch(*steps):
    """Run the steps in one request. Returns each step's milliseconds; raises Lost with what was on screen."""
    file = opt.out / "steps.json"
    file.write_text(json.dumps(steps), encoding="utf-8")
    r = run([opt.device, "batch", "--steps-file", str(file), "--json"])
    try:
        answer = json.loads(r.stdout or r.stderr)
    except ValueError:
        raise Lost("no answer from the device command: " + (r.stderr or r.stdout)[:300]) from None
    if not answer.get("success"):
        raise Lost(answer["error"]["message"].split(" Not dispatched")[0][:300])
    return [s["durationMs"] for s in answer["data"]["results"]]


def nodes():
    answer = device("snapshot", "-i", "--json")
    try:
        return json.loads(answer)["data"]["nodes"]
    except (ValueError, KeyError, TypeError):
        raise Lost("the screen couldn't be read: " + answer[:200]) from None


def on_screen():
    return [n["label"] for n in nodes() if n.get("label")]


def can_tap(name):
    """Whether the round button with this name is there and not greyed out. Its icon and its caption carry the name and
    always say enabled, so `label="Streams" enabled=true` passes on a page that never loaded: ask the button around it."""
    all_ = {n["index"]: n for n in nodes()}
    around = [all_.get(n.get("parentIndex")) for n in all_.values() if n.get("label") == name]
    return any(n and n.get("kind") == "button" and n.get("enabled") is True for n in around)


def until(test, what, seconds):
    """Seconds until the test passes. Looks at every turn whether the player opened."""
    began = time.time()
    while True:
        check_app()
        if test():
            return time.time() - began
        if time.time() - began > seconds:
            raise Lost("%s after %d s" % (what, seconds))


def page_ready(seconds=20):
    return until(lambda: can_tap("Streams"), "the page's buttons are still greyed out or missing", seconds)


def in_front():
    return adb("shell", "dumpsys activity activities | grep topResumedActivity")


def check_app():
    """Stop everything if the player opened; raise Lost if the app isn't in front."""
    top = in_front()
    if "Player" in top:
        adb("shell", "am", "force-stop", PKG)
        sys.exit("THE PLAYER OPENED. The app was stopped.")
    if PKG not in top:
        raise Lost("the app is not in front: " + (top.strip() or "nothing is"))


def picture(name, file, steps=()):
    """Run the steps, then take pictures until two in a row match, so logos and artwork have had time to arrive."""
    from PIL import Image, ImageChops
    shot, before = opt.out / (file + ".png"), None
    ms = batch(*steps, STILL, step("screenshot", path=str(shot)))
    for _ in range(8):
        now = Image.open(shot).convert("L").resize((135, 300)).crop((0, 12, 135, 300))   # without the clock
        if before and sum(ImageChops.difference(before, now).histogram()[13:]) < 60:
            break
        before = now
        batch(step("screenshot", path=str(shot)))
    else:
        print("      %s never stopped moving; its picture is a moment of that" % name)
    pictures.append((name, shot))
    return ms


def stop_recording():
    """What went wrong, or None. Never raises, so it can't hide the reason a page failed."""
    try:
        device("record", "stop", "--hide-touches")
    except Lost as why:
        return str(why)


def to_search():
    # Closed here and not with "open --relaunch", which gives up if Android still shows the app a moment after closing it.
    adb("shell", "am", "force-stop", PKG, must=True)
    began = time.time()
    while PKG in in_front():
        if time.time() - began > 15:
            raise Lost("the app didn't close")
        time.sleep(.2)
    device("open", PKG)
    batch(step("orientation", orientation="portrait"))   # a stopped run may have left it sideways
    batch(wait(label(opt.profile), 40), press(label(opt.profile)))
    go = (wait(label("Search"), 30), press(label("Search")), wait("role=text-field", 8))
    try:
        batch(*go)
    except Lost:
        if "Got it" not in on_screen():
            raise
        batch(press(label("Got it")), *go)   # the "what's new" sheet after an update


def still_after(clip):
    """Milliseconds from the first movement in the clip until the picture matches how it ended."""
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(clip), "-vf", "fps=20,scale=135:300,format=gray", "-f", "rawvideo", "-"],
                         capture_output=True)
    if raw.returncode or not raw.stdout:
        raise Lost("the clip can't be read: " + (raw.stderr.decode(errors="replace").strip() or "it is empty")[:200])
    f = np.frombuffer(raw.stdout, np.uint8).reshape(-1, 300, 135).astype(int)[:, 12:]   # without the clock
    moved = [i for i in range(len(f) - 1) if (abs(f[i + 1] - f[i]) > 12).sum() > 60]
    if not moved:
        return None
    return next((i - moved[0]) * 50 for i in range(moved[0], len(f)) if (abs(f[i] - f[-1]) > 12).mean() < .02)


pictures, failed = [], 0


def visit(title, tag, typed=True):
    query, _, name = title.partition("=")
    name = name or query
    info = label("More info: " + name)
    file = "%s-%s" % (re.sub(r"\W+", "-", name.lower()).strip("-"), tag)
    began, notes = time.time(), []
    if typed:
        batch(step("fill", selector="role=text-field", text=query), wait(info))
    clip, trouble = opt.out / (file + ".mp4"), None
    try:
        if opt.record:
            clip.unlink(missing_ok=True)
            device("record", "start", "--scope", "device", str(clip))
        batch(press(info))
        notes.append("buttons ready within %.1f s" % page_ready())
        picture(name + " " + tag, file)
    finally:
        if opt.record:
            trouble = stop_recording()
    if trouble:
        raise Lost("the recording didn't stop: " + trouble)
    page_ready(0)   # a page can still turn into "couldn't load" while its picture is taken
    if opt.record:
        end = still_after(clip)
        notes.append("nothing moved in the clip" if end is None else "picture final %d ms after it first moved" % end)
    if opt.streams:
        batch(press(label("Streams")))
        notes.append("streams within %.1f s" % until(lambda: "More ways to play" in on_screen(), "no streams", 25))
        picture(name + " streams", file + "-streams")
        batch(BACK)
        page_ready()
    if opt.sideways:
        try:
            picture(name + " sideways", file + "-sideways", (step("orientation", orientation="landscape-left"),))
            page_ready()
        finally:
            batch(step("orientation", orientation="portrait"), STILL)
        page_ready()
    batch(BACK, wait(info))
    check_app()
    print("ok    %-28s %-8s %4.1f s  %s" % (name, tag, time.time() - began, ", ".join(notes)), flush=True)


def round_of(tag, typed=True):
    global failed
    for title in opt.titles:
        for t, ty in ((tag, typed), ("again", False)) if tag == "first" and opt.again else ((tag, typed),):
            try:
                visit(title, t, ty)
            except Lost as why:
                failed += 1
                print("FAIL  %-28s %-8s %s" % (title, t, why), flush=True)
                try:
                    check_app()   # before anything else: this ends the run if the player is open
                except Lost as gone:
                    print("     ", gone)
                shot = opt.out / ("failed-%d.png" % failed)
                try:
                    print("      on screen:", ", ".join(on_screen()[:15]))
                    device("screenshot", str(shot))
                    pictures.append(("FAILED " + title, shot))
                except Lost:
                    pass
                to_search()   # one bad title doesn't stop the others
                break


def sheet():
    from PIL import Image, ImageDraw
    cells = []
    for text, file in pictures:
        im = Image.open(file).convert("RGB")
        im.thumbnail((640, 640))
        cell = Image.new("RGB", (im.width, 664), "white")
        cell.paste(im, (0, 24))
        ImageDraw.Draw(cell).text((4, 6), text[:44], fill="black")
        cells.append(cell)
    rows = [cells[i:i + 5] for i in range(0, len(cells), 5)]
    out = Image.new("RGB", (max(sum(c.width + 8 for c in r) for r in rows), 672 * len(rows)), "gray")
    for y, row in enumerate(rows):
        x = 0
        for c in row:
            out.paste(c, (x, y * 672))
            x += c.width + 8
    out.save(opt.out / "sheet.png")


if not opt.device or not Path(opt.device).is_file():
    sys.exit("Pass --device <agent-device.cmd>: open the emulator with device_open first.")
launcher = Path(opt.device).with_name("agent-device-launcher.mjs")
bound = re.findall(r'const bound = .*?"--serial","([^"]+)"', launcher.read_text(encoding="utf-8")) if launcher.is_file() else []
if bound != [opt.serial]:
    sys.exit("That command is for %s, not %s. Use the one device_open returns." % (bound or "no fixed device", opt.serial))
opt.device = str(Path(opt.device).resolve())
if opt.install:
    opt.install = str(Path(opt.install).resolve())
opt.out = opt.out.resolve()
opt.out.mkdir(parents=True, exist_ok=True)
avd = (adb("emu", "avd", "name").split() or ["nothing"])[0]
if avd != opt.avd:
    sys.exit("%s is %s, not %s." % (opt.serial, avd, opt.avd))

start = time.time()
if opt.install:
    r = adb("install", "-r", "-d", opt.install, timeout=300)
    if "Success" not in r:
        sys.exit("install failed: " + r.strip())
    adb("shell", "cmd", "package", "compile", "-m", "speed-profile", "-f", PKG, timeout=300)
stop_recording()   # one left by a stopped run would refuse every new one
try:
    adb("logcat", "-b", "crash", "-c", must=True)
    to_search()
    print("      in Search after %.1f s" % (time.time() - start), flush=True)
    round_of("first")
    if opt.restart:
        to_search()
        round_of("restart")
    crash = adb("logcat", "-b", "crash", "-d", must=True)
except Lost as why:
    failed += 1
    print("FAIL  the run stopped:", why)
    crash = adb("logcat", "-b", "crash", "-d")
if PKG in crash:
    failed += 1
    (opt.out / "crash.txt").write_text(crash, encoding="utf-8")
    print("CRASHED:", *re.findall(r"(?:FATAL EXCEPTION|Caused by|\w+(?:Error|Exception):).*", crash)[:6], sep="\n      ")
    print("      full text:", opt.out / "crash.txt")
if pictures:
    sheet()
    print("      pictures:", opt.out / "sheet.png")
for extra in opt.out.glob("recording-*.gesture-telemetry.json"):
    extra.unlink()
print("%s in %.0f s" % ("%d FAILED" % failed if failed else "all ok", time.time() - start))
sys.exit(1 if failed else 0)
