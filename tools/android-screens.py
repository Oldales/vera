#!/usr/bin/env python3
"""Every screen of the Android phone app, as pictures.

    python tools/android-screens.py --fetch

gets the newest ones into design/android-screens (not in Git) and says which commit they're of, and whether main has
changed the app since. GitHub takes them again at every change to main (.github/workflows/android-screens.yml) and
keeps them on the branch "screens": https://github.com/Oldales/vera/tree/screens

To take them from the code you have here, on an emulator (the app is a build of its own, on made-up data):

    python tools/android-screens.py --serial emulator-5560               every screen
    python tools/android-screens.py --serial emulator-5560 home film     the ones these tests take
    python tools/android-screens.py --boot                               on an emulator it makes and starts itself
    python tools/android-screens.py --serial … --explore "wait:Continue Watching; tap:Search; words; shot:search"

--explore is for writing a new step (tv/app/src/androidTestMobile/…/lab/ScreenTests.kt): it does what it's told and says
what's on the screen. --fixture opens another made-up account (tv/app/src/lab/assets). Exits 1 if a screen couldn't be
opened, or if the pictures --fetch got are older than the app on main.
"""
import argparse
import base64
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TV = ROOT / "tv"
TESTS = TV / "app/src/androidTestMobile/java/com/notdxbi/dxbi/tv/lab/ScreenTests.kt"
PKG = "com.oldales.vera.lab"
RUNNER = f"{PKG}.test/androidx.test.runner.AndroidJUnitRunner"
CLASSES = "com.notdxbi.dxbi.tv.lab"
ON_PHONE = "/data/local/tmp/vera-screens"
BRANCH = "screens"
# What the phone app's lab build compiles and shows (the workflow's `paths` are the same). Android TV (`src/tv`),
# iPhone shared engine (`engine-ios`), unit tests (`src/test*`), synced WebView bundles (`src/main/assets`), and
# non-UI JS modules (`vera/sync`, `vera/picker`, `vera/party`, `vera/tv2`, ...) don't change any picture here.
# Of the iPhone's made-up accounts Android only shows home.json: the others change no picture here.
APP = [
    "tv/app/src/main",
    ":!tv/app/src/main/assets",
    "tv/app/src/mobile",
    "tv/app/src/lab",
    "tv/app/src/castLab",
    "tv/app/src/androidTestMobile",
    "tv/app/build.gradle.kts",
    "tv/build.gradle.kts",
    "tv/gradle.properties",
    "tv/settings.gradle.kts",
    "tv/gradle",
    "ios/Tests/Fixtures/home.json"
]
# Inputs to Gradle's `write*Data` task (tools/android-lab-data.mjs -> plugin.json: Settings + Moods). A change here
# only retakes the pictures when the generated plugin.json output actually changes, so sync/catalog/reco refactors
# that touch dxbi.plugin.js or vera/reco/catalog.js skip the 10-minute screenshot run.
LAB_DATA = [
    "tools/android-lab-data.mjs",
    "tools/android-lab-stats.mjs",
    "vera/test/fixtures/stats-answers.json",
    "dxbi.plugin.js",
    "vera/module-script.mjs",
    "vera/test/mood-app.mjs",
    "vera/core/adult-safety.js",
    "vera/bridge",
    "vera/ai",
    "vera/reco",
    "vera/search"
]
# (and how the pictures are taken: a change there takes them again, but doesn't make them old)
HOW = ["tools/android-screens.py", ".github/workflows/android-screens.yml"]
# The phone in the design's mockups: 393 x 852 dp
AVD, IMAGE = "vera-screens", "system-images;android-35;google_apis;x86_64"
AVD_CONFIG = {"hw.lcd.width": 1179, "hw.lcd.height": 2556, "hw.lcd.density": 480, "hw.ramSize": "3072M", "hw.camera.back": "none", "hw.camera.front": "none"}


KEPT, HERE = ROOT / "design/android-screens", ROOT / "design/android-screens-here"


def arguments():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("tests", nargs="*", help="tests of ScreenTests.kt (default: all)")
    ap.add_argument("--fetch", action="store_true", help="get the newest pictures of main")
    ap.add_argument("--serial", help="the emulator to use, as adb devices names it")
    ap.add_argument("--boot", action="store_true", help="make and start an emulator for it, and close it at the end")
    ap.add_argument("--no-build", action="store_true", help="with the app as it was built last")
    ap.add_argument("--explore", metavar="STEPS")
    ap.add_argument("--fixture", default="android")
    ap.add_argument("--out", type=Path, help="default: design/android-screens for --fetch, design/android-screens-here for the rest")
    ap.add_argument("--shard", metavar="1/4", help="only this part of the tests")
    ap.add_argument("--join", nargs="+", type=Path, metavar="FOLDER", help="make one set of the shards' folders")
    ap.add_argument("--touched", metavar="COMMIT", help="say yes or no: has the app, or how its pictures are taken, changed since COMMIT")
    return ap.parse_args()


def run(*cmd, cwd=ROOT, timeout=900, check=True):
    p = subprocess.run([str(c) for c in cmd], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if check and p.returncode:
        sys.exit(f"{' '.join(map(str, cmd))[:200]}: exit {p.returncode}\n{(p.stdout + p.stderr).strip()[-4000:]}")
    return p.stdout.strip()


def all_tests():
    return re.findall(r"@Test\s+fun (\w+)\(", TESTS.read_text(encoding="utf-8"))


# (half minutes on GitHub, for the ones that take longer than one; only so its parts end together)
LONG = {"settingsPages": 9, "home": 4.5, "series": 4.5, "cast": 4.3, "film": 3.6, "shareEnter": 3.5, "homeMenus": 3.3, "season": 2.9, "shareFrom": 2.8, "filmMenus": 2.4, "editHome": 2.3, "settingsSheets": 2, "search": 1.8, "player": 1.6, "profile": 1.4, "stats": 1.4, "playerSheets": 1.3, "streams": 1.3, "share": 1.3, "seasonExtras": 1.2, "librarySelect": 1.2}


def shared_out(tests, parts):
    """The longest first, each to the part with the least to do"""
    out = [[] for _ in range(parts)]
    for name in sorted(tests, key=lambda name: -LONG.get(name, 1)):
        min(out, key=lambda part: sum(LONG.get(n, 1) for n in part)).append(name)
    return out


# ---- the pictures main has


def fetch(out):
    run("git", "fetch", "--quiet", "--depth=1", "origin", f"+refs/heads/{BRANCH}:refs/remotes/origin/{BRANCH}")
    run("git", "fetch", "--quiet", "origin", "main")
    tar = subprocess.run(["git", "archive", f"origin/{BRANCH}"], cwd=ROOT, capture_output=True, check=True).stdout
    empty(out)
    with tarfile.open(fileobj=io.BytesIO(tar)) as files:
        files.extractall(out, filter="data")
    taken = json.loads((out / "taken.json").read_text(encoding="utf-8"))
    print(f"{len(list(out.glob('*.png')))} pictures in {out}\nof main at {taken['commit'][:8]}, taken {taken['at']}")
    if taken["failed"]:
        print(f"NOT COMPLETE: these screens couldn't be opened, so their pictures are missing: {', '.join(taken['failed'])}")
    known = subprocess.run(["git", "cat-file", "-e", taken["commit"]], cwd=ROOT, capture_output=True).returncode == 0
    if not known:
        since = "(its commit isn't here)"
    else:
        since = run("git", "log", "--oneline", f"{taken['commit']}..origin/main", "--", *APP)
        if not since and lab_data_changed(taken["commit"], "origin/main"):
            since = run("git", "log", "--oneline", f"{taken['commit']}..origin/main", "--", *LAB_DATA)
    if since:
        print(f"OLD: main has changed the phone app since:\n{since}\nThe new pictures come when this has finished (if it failed, run it again there): "
              "https://github.com/Oldales/vera/actions/workflows/android-screens.yml")
        return 1
    print("Nothing in the phone app has changed on main since.")
    return 1 if taken["failed"] else 0


def empty(folder):
    """Only ever a folder this made (it has a taken.json from the start): any other with something in it stops here"""
    if folder.exists() and any(folder.iterdir()):
        other = [f.name for f in folder.iterdir() if f.suffix != ".png" and f.name not in ("taken.json", "README.md")]
        if other or not (folder / "taken.json").is_file():
            sys.exit(f"{folder} isn't a folder of these pictures: give another with --out")
        shutil.rmtree(folder)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "taken.json").write_text("{}", encoding="utf-8")


# ---- taking them


def sdk():
    for at in (os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"), r"D:\Android\Sdk", Path.home() / "Android/Sdk", Path.home() / "Library/Android/sdk"):
        if at and Path(at).is_dir():
            return Path(at)
    sys.exit("no Android SDK: set ANDROID_HOME")


class Phone:
    def __init__(self, serial):
        self.adb = sdk() / "platform-tools" / ("adb.exe" if os.name == "nt" else "adb")
        self.serial = serial
        self.restart = None  # (only an emulator this started itself may be started again)
        self.prepared = False

    def __call__(self, *cmd, check=True, timeout=300):
        return run(self.adb, "-s", self.serial, *cmd, check=check, timeout=timeout)

    def answers(self):
        try:
            return self("shell", "getprop", "sys.boot_completed", check=False, timeout=30) == "1"
        except subprocess.TimeoutExpired:
            return False

    def test(self, name, **said):
        """One test in a process of its own, on a cleared app. What went wrong, if anything did, and what the app asked for in vain"""
        self("shell", f"pm clear {PKG} >/dev/null && rm -rf {ON_PHONE} && mkdir -p {ON_PHONE}")
        self("logcat", "-c", check=False)
        args = dict(said)
        if self.prepared:
            args.setdefault("prepared", "1")
        extras = [part for key, value in args.items() for part in ("-e", key, value)]
        try:
            answer = self("shell", "am", "instrument", "-w", "-e", "class", f"{CLASSES}.{name}", *extras, RUNNER, check=False, timeout=900)
        except subprocess.TimeoutExpired:
            answer = "it took over 15 minutes"
        log = self("logcat", "-d", "-v", "raw", "-s", "VeraLab", "VeraWords", "AndroidRuntime:E", check=False, timeout=60).splitlines()
        wrong = "" if re.search(r"^OK \(1 test\)", answer, re.M) else reason(answer, log)
        return wrong, list(dict.fromkeys(line for line in log if line and not line.startswith("---------")))


def reason(answer, log):
    for line in answer.splitlines():
        if re.search(r"(Error|Exception)\b.*:|shortMsg|took over", line) and not line.startswith("Error in "):
            return line.strip()[:600]
    crash = [line for line in log if "FATAL" in line or "Exception" in line]
    return (crash or [answer[-600:]])[0]


def build():
    print("building…", flush=True)
    gradle = TV / ("gradlew.bat" if os.name == "nt" else "gradlew")
    run(gradle, "assembleMobileLab", "assembleMobileLabAndroidTest", "--build-cache", "-q", cwd=TV, timeout=3600)


def install(phone):
    apks = TV / "app/build/outputs/apk"
    for apk in (apks / "mobile/lab/app-mobile-universal-lab.apk", *(apks / "androidTest/mobile/lab").glob("*.apk")):
        phone("install", "-r", "-t", apk)


def prepare(phone):
    """One-time emulator settings so each test doesn't repeat them; falls back to in-test setup if any fail right after boot"""
    out = phone("shell", " && ".join([
        f"mkdir -p {ON_PHONE}",
        "settings put secure immersive_mode_confirmations confirmed",
        "settings put global hide_error_dialogs 1",
        "settings put global window_animation_scale 0",
        "settings put global transition_animation_scale 0",
        "settings put global sysui_demo_allowed 1",
        # (Wi-Fi's symbol is there once, twice or not at all, another way at each start)
        "settings put secure icon_blacklist wifi,mobile",
        # (the keyboard is light, as on the pictures so far: keyboard() waits for that)
        "cmd uimode night no",
        "echo PREPARED_OK",
    ]), check=False)
    phone.prepared = "PREPARED_OK" in out


def boot():
    """An emulator of its own, as the design's phone is"""
    tool = lambda *at: next((f for f in (sdk().joinpath(*at).with_suffix(s) for s in (".bat", ".exe", "")) if f.is_file()), None)
    packages = []
    if not tool("emulator", "emulator"):
        packages.append("emulator")
    folder = sdk() / IMAGE.replace(";", "/")
    if not folder.is_dir():
        packages.append(IMAGE)
    if packages:
        subprocess.run([tool("cmdline-tools", "latest", "bin", "sdkmanager"), *packages], input="y\n" * 20, text=True, check=True, stdout=subprocess.DEVNULL)
    # (said out loud, so avdmanager, the emulator and this look in one place: on GitHub's machines they don't by themselves)
    home = Path(os.environ.setdefault("ANDROID_AVD_HOME", str(Path.home() / ".android/avd")))
    home.mkdir(parents=True, exist_ok=True)
    if AVD not in run(tool("emulator", "emulator"), "-list-avds").split():
        subprocess.run([tool("cmdline-tools", "latest", "bin", "avdmanager"), "create", "avd", "-n", AVD, "-k", IMAGE, "-d", "pixel_6"], input="no\n", text=True, check=True, stdout=subprocess.DEVNULL)
    config = home / f"{AVD}.avd/config.ini"
    if config.is_file():
        lines = [line for line in config.read_text().splitlines() if line.split("=")[0].strip() not in AVD_CONFIG]
        config.write_text("\n".join(lines + [f"{key}={value}" for key, value in AVD_CONFIG.items()]) + "\n")
    phone = Phone("emulator-5570")
    phone.restart = lambda: start(phone, tool("emulator", "emulator"))
    phone.process = None
    phone.restart()
    return phone


def start(phone, emulator):
    if phone.process:
        stop(phone.process)
    phone.prepared = False
    # (20 frames a second: Vera's screens never stop moving, and without a graphics card drawing 60 leaves no time for the app)
    draws = os.environ.get("EMULATOR_GPU", "host")
    log = ROOT / "tv/app/build/emulator.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    with open(log, "w") as out:
        phone.process = subprocess.Popen(
            [emulator, "-avd", AVD, "-port", phone.serial[-4:], "-no-window", "-no-audio", "-no-boot-anim", "-no-snapshot", "-no-metrics", "-camera-back", "none", "-camera-front", "none", "-gpu", draws, "-vsync-rate", "20"],
            stdout=out, stderr=out, start_new_session=True)
    print("starting the emulator…", flush=True)
    end = time.time() + 600
    while not phone.answers():
        if time.time() > end or phone.process.poll() is not None:
            sys.exit(f"the emulator didn't start\n{log.read_text(errors='replace')[-3000:]}")
        time.sleep(1.5)
    fresh_status_bar(phone)


def fresh_status_bar(phone):
    """Android measures its status bar as it starts, at times before it knows of the camera's cutout: the bar is then cut off
    on every picture, or the clock is elsewhere. Started again it always knows"""
    def said(command):
        try:
            return phone("shell", command, check=False, timeout=30).strip()
        except subprocess.TimeoutExpired:
            return ""
    end = time.time() + 120
    old = ""
    while time.time() < end:
        now = said("pidof com.android.systemui")
        if now.isdigit() and not old:
            old = now
        if now.isdigit() and now == old:
            said(f"su 0 kill {old}")
        elif now.isdigit() and "StatusBar}" in said("dumpsys window windows"):
            return
        time.sleep(1)
    # (no pictures rather than a set of wrong ones: they're what the app should look like)
    sys.exit("Android's status bar couldn't be started again")


def stop(process):
    """The emulator and what it started, also when it no longer listens"""
    if os.name == "nt":
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True)
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    process.wait(30)


def attempt(phone, name):
    try:
        wrong, log = phone.test(f"ScreenTests#{name}")
    except (subprocess.TimeoutExpired, SystemExit) as e:
        if not phone.restart:
            raise
        wrong, log = str(e)[:300], []
    # (an emulator that died says nothing about the screen: a new one goes on where it stopped)
    if wrong and phone.restart and not phone.answers():
        print(f"the emulator stopped during {name}", flush=True)
        phone.restart()
        install(phone)
        prepare(phone)
        wrong = f"the emulator stopped ({wrong})"
    return wrong, log


def take(phone, tests, out):
    empty(out)
    failed, asked, pictures = {}, {}, {}
    for name in tests:
        began = time.time()
        wrong, log = attempt(phone, name)
        if wrong:
            # (once more: an emulator can be slow once. A step that's wrong fails again; what it saw is kept either way)
            phone("pull", f"{ON_PHONE}/failed-{name}.png", out, check=False)
            print(f"again {name}: {wrong[:300]}", flush=True)
            wrong, log = attempt(phone, name)
        got = phone("shell", "ls", ON_PHONE, check=False).split() if not wrong or "No such" not in wrong else []
        got = [f for f in got if f.endswith(".png")]
        if got:
            phone("pull", f"{ON_PHONE}/.", out)
        pictures[name] = [f[:-4] for f in sorted(got, key=lambda f: (re.sub(r"(-\d+)?\.png$", "", f), len(f), f)) if not f.startswith("failed-")]
        if not wrong and not pictures[name]:
            wrong = "it kept no picture"
        if wrong:
            failed[name] = wrong
        vain = [line for line in log if line.startswith("no ")]
        if vain:
            asked[name] = vain
        print(f"{'FAILED' if wrong else 'ok'} {name} {time.time() - began:.0f} s{': ' + wrong if wrong else ''}", flush=True)
        for line in vain:
            print(f"   {line}", flush=True)
    write(out, pictures, failed, asked)
    return 1 if failed else 0


# ---- the set


def write(out, pictures, failed, asked):
    commit = os.environ.get("SCREENS_COMMIT") or run("git", "rev-parse", "HEAD")
    changed = "" if os.environ.get("SCREENS_COMMIT") or not run("git", "status", "--porcelain", "--", *APP, *LAB_DATA) else " with changes that aren't committed"
    taken = {"commit": commit, "at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"), "failed": failed, "asked": asked, "pictures": pictures}
    (out / "taken.json").write_text(json.dumps(taken, indent=1), encoding="utf-8")
    words = [
        "# Every screen of Vera on an Android phone", "",
        f"Taken {taken['at']} from the app at commit [`{commit[:8]}`](https://github.com/Oldales/vera/commit/{commit}){changed}, on made-up films and people. "
        "GitHub takes them all again at every change to `main`, so don't edit this branch. "
        "`python tools/android-screens.py --fetch` gets them and says whether they're still current.", "",
    ]
    if failed:
        words += ["> [!WARNING]", "> These couldn't be opened, so their pictures are missing: " + ", ".join(failed), ""]
    for name, shown in pictures.items():
        if shown:
            words += [f"## {title(name)}", "", "\n".join(f'<a href="{p}.png"><img src="{p}.png" height="420" alt="{p}" title="{p}"></a>' for p in shown), ""]
    (out / "README.md").write_text("\n".join(words), encoding="utf-8")


def title(name):
    return re.sub(r"(?<=[a-z])([A-Z])", lambda m: " " + m[1].lower(), name).capitalize()


def join(folders, out):
    parts = [json.loads((folder / "taken.json").read_text(encoding="utf-8")) for folder in folders]
    parts = [part for part in parts if part]
    # (a part of the run that never finished says nothing about the app: the set from before stays, and is called old)
    gone = set(all_tests()) - {name for part in parts for name in part["pictures"]}
    if gone:
        sys.exit(f"::error::a part of the run gave nothing back ({', '.join(sorted(gone))}): run it again")
    empty(out)
    for folder in folders:
        for picture in folder.glob("*.png"):
            if not picture.name.startswith("failed-"):
                shutil.copy(picture, out)
    both = {key: {name: said for part in parts for name, said in part[key].items()} for key in ("pictures", "failed", "asked")}
    order = {name: both["pictures"][name] for name in all_tests()}
    write(out, order, both["failed"], both["asked"])
    print(f"{sum(map(len, order.values()))} pictures; failed: {', '.join(both['failed']) or 'none'}")
    for name, lines in both["asked"].items():
        # (GitHub shows these on the run's page)
        print(f"::warning title={title(name)}::the made-up account has no answer for: {' | '.join(lines)[:900]}")
    for name, why in both["failed"].items():
        print(f"::error title={title(name)}::{why[:900]}")
    return 1 if both["failed"] else 0


def git_changed(since, target, paths):
    diff = subprocess.run(["git", "diff", "--quiet", since, target, "--", *paths], cwd=ROOT).returncode
    if diff not in (0, 1):
        sys.exit(f"git couldn't compare with {since}")
    return diff == 1


def lab_data_at(rev):
    """The generated plugin.json (Settings + Moods) at `rev`, or None if it couldn't be built."""
    archive = subprocess.run(["git", "archive", rev, "--", *LAB_DATA], cwd=ROOT, capture_output=True)
    if archive.returncode != 0:
        return None
    with tempfile.TemporaryDirectory() as tmp:
        with tarfile.open(fileobj=io.BytesIO(archive.stdout)) as files:
            files.extractall(tmp, filter="data")
        # Pin ESM mode so older Node versions don't need module-syntax detection for vera/**/*.js
        (Path(tmp) / "package.json").write_text('{"type":"module"}\n', encoding="utf-8")
        out = Path(tmp) / "out"
        try:
            gen = subprocess.run(
                ["node", str(Path(tmp) / "tools/android-lab-data.mjs"), "--out", str(out)],
                cwd=tmp, capture_output=True, timeout=30,
            )
        except (FileNotFoundError, subprocess.TimeoutExpired):
            return None
        plugin_json = out / "plugin.json"
        return plugin_json.read_bytes() if gen.returncode == 0 and plugin_json.is_file() else None


def lab_data_changed(since, target="HEAD"):
    if not git_changed(since, target, LAB_DATA):
        return False
    before, after = lab_data_at(since), lab_data_at(target)
    # (if either commit couldn't generate plugin.json, fail safe and retake the pictures)
    return before is None or after is None or before != after


def touched(since):
    print("yes" if git_changed(since, "HEAD", [*APP, *HOW]) or lab_data_changed(since) else "no")


def main():
    opt = arguments()
    if opt.touched:
        return touched(opt.touched)
    if opt.fetch:
        return fetch(opt.out or KEPT)
    if opt.join:
        return join(opt.join, opt.out or HERE)
    tests = opt.tests or all_tests()
    unknown = set(tests) - set(all_tests())
    if unknown:
        sys.exit(f"no such test: {', '.join(unknown)}. There are: {', '.join(all_tests())}")
    if opt.shard:
        part, parts = map(int, opt.shard.split("/"))
        tests = shared_out(tests, parts)[part - 1]
    if not opt.boot and not opt.serial:
        sys.exit("say which emulator with --serial, or --boot for one of its own")
    # (built first: an emulator beside Gradle is too slow to answer)
    if not opt.no_build:
        build()
    phone = boot() if opt.boot else Phone(opt.serial)
    try:
        return on(phone, tests, opt)
    finally:
        if opt.boot:
            phone("emu", "kill", check=False)


def on(phone, tests, opt):
    install(phone)
    prepare(phone)
    out = opt.out or HERE
    if not opt.explore:
        return take(phone, tests, out)
    wrong, log = phone.test("Explore", steps=base64.b64encode(opt.explore.encode()).decode(), fixture=opt.fixture)
    print("\n".join(log))
    empty(out)
    phone("pull", f"{ON_PHONE}/.", out, check=False)
    print(wrong or f"pictures in {out}")
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
