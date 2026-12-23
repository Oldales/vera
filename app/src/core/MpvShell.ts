import { app, BrowserWindow, ipcMain, nativeImage, screen } from "electron";
import { randomBytes } from "crypto";
import { spawn, execFile, execFileSync, type ChildProcess } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "fs";
import { connect, type Socket } from "net";
import { join } from "path";
import { IPC_CHANNELS } from "../constants";
import { getLogger } from "../utils/logger";
import { discardMpvLog, openMpvLog } from "../utils/MpvLog";
import { mpvSocketPath, privateDir } from "../utils/PrivateDir";
import { resolveContainedPath } from "../utils/Security";
import { isTrustedIpcSender } from "../utils/IpcSender";
import { validateMpvCommand, validateMpvObserveProp, validateMpvSetProp } from "../utils/MpvPolicy";
export { ALLOWED_MPV_COMMANDS, ALLOWED_MPV_PROPS, validateMpvCommand, validateMpvObserveProp, validateMpvSetProp } from "../utils/MpvPolicy";
import { isFullScreen, setFullScreen, useCustomFullScreen } from "./Maximize";
import MpvSubtitleStyle from "./MpvSubtitleStyle";
import TaskbarPreview from "./TaskbarPreview";

// dx.bi plays video the way the official Stremio desktop app does: in mpv, behind the page.
//
// Stremio's web app has a player for its own desktop shell (ShellVideo). When it finds a WebView2-style
// `chrome.webview` transport it sends that shell mpv commands ("mpv-command", "mpv-set-prop",
// "mpv-observe-prop") and listens for "mpv-prop-change" / "mpv-event-ended", keeping its own player
// screen, menus and addon subtitles on top. The preload provides that transport (preload/mpvShell.ts);
// this side runs mpv and answers it.
//
// mpv draws into a borderless video window kept exactly behind the dx.bi window. The dx.bi window is
// transparent and owned by the video window (an owned window always stays above its owner), and
// while a video plays Stremio makes the page background transparent, so the picture shows through.

const logger = getLogger("MpvShell");

/** In the names of this run's socket and pictures in the shared temp folder, so nothing can wait there for them */
const RUN_ID = randomBytes(8).toString("hex");

// Windows leaves owned windows out of the taskbar and Alt+Tab unless they carry WS_EX_APPWINDOW,
// and Electron has no option for it, so it's set through user32 (koffi). The style stays when the
// owner changes (picture-in-picture), so once is enough.
function keepInSwitcher(win: BrowserWindow): void {
    if (process.platform !== "win32") return;
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const koffi = require("koffi");
        const user32 = koffi.load("user32.dll");
        const getLong = user32.func("intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int index)");
        const setLong = user32.func("intptr_t __stdcall SetWindowLongPtrW(intptr_t hwnd, int index, intptr_t value)");
        const buf = win.getNativeWindowHandle();
        const hwnd = buf.length >= 8 ? buf.readBigInt64LE(0) : BigInt(buf.readInt32LE(0));
        const GWL_EXSTYLE = -20, WS_EX_APPWINDOW = 0x40000;
        const style = BigInt(getLong(hwnd, GWL_EXSTYLE));
        setLong(hwnd, GWL_EXSTYLE, style | BigInt(WS_EX_APPWINDOW));
    } catch (err) {
        logger.warn(`Couldn't keep dx.bi in the taskbar and Alt+Tab: ${err}`);
    }
}
const DEBUG = process.env.DXBI_MPV_DEBUG === "1";

// ---- Merged window (Windows) ----
//
// Discord, OBS and the like record one window. With the picture in a separate window behind dx.bi,
// sharing the dx.bi window showed the HUD over a see-through hole (black). Merged, mpv draws straight
// into the dx.bi window (--wid = dx.bi), under the transparent page, as ynoTV does with WebView2: one
// window holds both picture and interface. mpv handles the rest itself in --wid mode: it disables its
// own child window (clicks fall through to the page) and resizes it with the parent.
//
// Switch back to the old two-window way without rebuilding: create an empty file named
// "split_video_window" in %APPDATA%\dxbi (or set DXBI_MERGED=0), then restart dx.bi.
const splitFlag = () => join(app.getPath("userData"), "split_video_window");
function mergedWanted(): boolean {
    if (process.platform !== "win32") return false;
    if (process.env.DXBI_MERGED === "0") return false;
    if (process.env.DXBI_MERGED === "1") return true;
    return !existsSync(splitFlag());
}

interface Win32 {
    FindWindowExW: (parent: bigint, after: bigint, cls: string, title: string | null) => bigint | number;
    SetParent: (child: bigint, parent: bigint) => bigint | number;
    SetWindowPos: (hwnd: bigint, after: bigint, x: number, y: number, cx: number, cy: number, flags: number) => number;
    ShowWindow: (hwnd: bigint, cmd: number) => number;
    GetClientRect: (hwnd: bigint, rect: { left: number; top: number; right: number; bottom: number }) => number;
}
let win32: Win32 | null | undefined;
function user32(): Win32 | null {
    if (win32 !== undefined) return win32;
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const koffi = require("koffi");
        const lib = koffi.load("user32.dll");
        const RECT = koffi.struct("DXBI_RECT", { left: "long", top: "long", right: "long", bottom: "long" });
        win32 = {
            FindWindowExW: lib.func("intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, const char16_t *cls, const char16_t *title)"),
            SetParent: lib.func("intptr_t __stdcall SetParent(intptr_t child, intptr_t parent)"),
            SetWindowPos: lib.func("int __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)"),
            ShowWindow: lib.func("int __stdcall ShowWindow(intptr_t hwnd, int cmd)"),
            GetClientRect: lib.func("int __stdcall GetClientRect(intptr_t hwnd, _Out_ DXBI_RECT *rect)"),
        };
        void RECT;
    } catch (err) {
        logger.warn(`user32 unavailable, merged window off: ${err}`);
        win32 = null;
    }
    return win32;
}
function hwndOf(win: BrowserWindow): bigint {
    const buf = win.getNativeWindowHandle();
    return buf.length >= 8 ? buf.readBigInt64LE(0) : BigInt(buf.readInt32LE(0));
}
const HWND_BOTTOM = BigInt(1);
const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10, SWP_ASYNCWINDOWPOS = 0x4000;
const SW_HIDE = 0, SW_SHOWNA = 8;

// Hyprland (a tiling Wayland compositor) needs the video window placed through its own IPC: see hyprFollow
const HYPRLAND = process.platform === "linux" && !!process.env.HYPRLAND_INSTANCE_SIGNATURE;
const VIDEO_TITLE = "dxbi-video";
interface HyprClient { address: string; pid: number; title: string; monitor: number; workspace: { id: number }; at: [number, number]; size: [number, number] }
interface HyprMonitor { id: number; x: number; y: number; width: number; height: number; scale: number }
// Requests go straight to Hyprland's socket: a hyprctl process per request was too slow to keep the
// video window under dx.bi while it's dragged around
const HYPR_SOCKET = HYPRLAND ? join(process.env.XDG_RUNTIME_DIR || "", "hypr", process.env.HYPRLAND_INSTANCE_SIGNATURE || "", ".socket.sock") : "";
function hyprRequest(request: string): Promise<string> {
    return new Promise((resolve) => {
        const socket = connect(HYPR_SOCKET);
        let out = "";
        socket.on("data", (d) => { out += d; });
        socket.on("end", () => resolve(out));
        socket.on("error", (err) => {
            logger.warn(`Hyprland request failed: ${err.message}`);
            resolve("");
        });
        socket.write(request);
    });
}
// Several dispatches in one request, applied in order
async function hyprDispatch(...lua: string[]): Promise<void> {
    if (lua.length) await hyprRequest(`[[BATCH]]${lua.map((l) => `dispatch ${l}`).join(";")}`);
}
async function hyprJson<T>(what: string): Promise<T | null> {
    try { return JSON.parse(await hyprRequest(`j/${what}`)); } catch { return null; }
}
// dx.bi's two windows as Hyprland has them. A window that's only just been shown isn't listed yet,
// so the video window is looked for a few times.
async function hyprWindows(tries: number): Promise<{ main?: HyprClient; video?: HyprClient }> {
    for (let i = 1; ; i++) {
        const mine = ((await hyprJson<HyprClient[]>("clients")) || []).filter((c) => c.pid === process.pid);
        const found = { main: mine.find((c) => c.title !== VIDEO_TITLE), video: mine.find((c) => c.title === VIDEO_TITLE) };
        if ((found.main && found.video) || i >= tries) return found;
        await new Promise((r) => setTimeout(r, 100));
    }
}

// Picture-in-picture's handle: a see-through window over the little video (mpv's picture takes the
// mouse otherwise). Drag it anywhere to move the video; double-click it, or its button, to go back
// to dx.bi. It tells the app what happened through its page title ("drag-3", "back-4"…), so it needs
// no preload. The 1% black is what makes Windows hand it the mouse: fully clear pixels let
// clicks through to whatever is under them.
const PIP_HANDLE = `<!doctype html><meta charset="utf-8"><style>
html, body { margin: 0; height: 100%; overflow: hidden; background: rgba(0,0,0,.01); cursor: grab; user-select: none; font: 600 13px "Segoe UI", system-ui, sans-serif; }
body.drag { cursor: grabbing; }
.bar { position: fixed; top: 0; left: 0; right: 0; display: flex; justify-content: flex-end; gap: 6px; padding: 8px; background: linear-gradient(rgba(0,0,0,.6), transparent); opacity: 0; transition: opacity .15s; }
body:hover .bar { opacity: 1; }
button { border: 0; border-radius: 6px; padding: 6px 10px; background: rgba(20,20,20,.85); color: #fff; font: inherit; cursor: pointer; }
button:hover { background: #fff; color: #000; }
</style><div class="bar"><button data-say="pause" title="Play / pause">⏯</button><button data-say="back" title="Back to Vera">⤢ Back to Vera</button></div>
<script>
let n = 0;
const say = (what) => { document.title = what + "-" + (++n); };
document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    document.body.setPointerCapture(e.pointerId);
    document.body.classList.add("drag");
    say("drag");
});
const end = () => { if (document.body.classList.contains("drag")) { document.body.classList.remove("drag"); say("end"); } };
document.addEventListener("pointerup", end);
document.addEventListener("pointercancel", end);
document.addEventListener("lostpointercapture", end);
document.addEventListener("dblclick", (e) => { if (!e.target.closest("button")) say("back"); });
document.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) say(b.dataset.say); });
</script>`;

// Qt WebChannel message types that Stremio's shell transport speaks
const SIGNAL = 1;
const INIT = 3;
const INVOKE_METHOD = 6;

export default class MpvShell {
    private static mpv: ChildProcess | null = null;
    private static socket: Socket | null = null;
    private static videoWindow: BrowserWindow | null = null;
    private static mainWindow: BrowserWindow | null = null;
    private static handle: BrowserWindow | null = null;
    private static drag: { x: number; y: number; bounds: Electron.Rectangle; timer: NodeJS.Timeout } | null = null;
    private static requestId = 0;
    private static answers = new Map<number, (message: any) => void>();
    private static subtitleStyle = new MpvSubtitleStyle(
        (name, done) => this.command(["get_property", name], (message) => {
            if (message.error === "success") done(message.data);
        }),
        (name, value) => this.command(["set_property", name, value]),
    );
    private static observed = new Map<string, number>(); // property name → observe id
    private static queue: string[] = [];
    private static playing = false;
    private static taskbarPreview: TaskbarPreview | null = null;
    /** mpv draws into the dx.bi window itself (see "Merged window" above) */
    private static merged = false;
    private static mpvChild: bigint | null = null; // mpv's own child window, in merged mode
    private static findTimer: NodeJS.Timeout | null = null;

    // Settings → Vera → "Play videos with mpv" switched off: the browser player instead
    private static offFlag = () => join(app.getPath("userData"), "use_browser_player");
    private static probeCachePath = () => join(app.getPath("userData"), "mpv-probe-cache.json");
    private static cachedMpvVersion: string | null = null;

    /** mpv to use, if Vera should play through mpv on this computer */
    public static mpvPath(): string | null {
        if (existsSync(this.offFlag())) return null;
        return this.bundledPath();
    }

    /** mpv Vera could play with here, whether or not it's switched on */
    public static bundledPath(): string | null {
        if (process.env.DXBI_MPV === "0") return null;
        const custom = process.env.DXBI_MPV_PATH;
        if (custom) return existsSync(custom) ? custom : null;
        if (process.platform === "win32") {
            const bundled = app.isPackaged
                ? join(process.resourcesPath, "mpv", "mpv.exe")
                : join(__dirname, "..", "..", "mpv", "mpv.exe");
            return existsSync(bundled) ? bundled : null;
        }
        // Elsewhere only when asked for (development): Linux and macOS keep the built-in player for now
        if (process.env.DXBI_MPV === "1") {
            try { return execFileSync("which", ["mpv"], { encoding: "utf8" }).trim() || null; } catch { return null; }
        }
        return null;
    }

    private static parseMpvVersion(stdout: string): string | null {
        const firstLine = String(stdout || "").split(/\r?\n/)[0] || "";
        const m = /(\d+\.\d+(?:\.\d+)?)/.exec(firstLine);
        return m ? m[1] : null;
    }

    private static readProbeCache(bin: string): { ok: boolean; version?: string } | null {
        try {
            const st = statSync(bin);
            const raw = readFileSync(this.probeCachePath(), "utf8");
            const c = JSON.parse(raw);
            if (c && c.path === bin && c.mtimeMs === st.mtimeMs && c.size === st.size && c.ok === true) {
                if (typeof c.version === "string" && c.version) this.cachedMpvVersion = c.version;
                return { ok: true, version: typeof c.version === "string" ? c.version : undefined };
            }
        } catch { /* cache missing or unreadable */ }
        return null;
    }

    private static writeProbeCache(bin: string, version: string | null): void {
        try {
            const st = statSync(bin);
            writeFileSync(this.probeCachePath(), JSON.stringify({
                path: bin,
                mtimeMs: st.mtimeMs,
                size: st.size,
                ok: true,
                version: version || undefined,
            }));
        } catch { /* non-fatal */ }
    }

    private static execFileAsync(file: string, args: string[]): Promise<string> {
        return new Promise((resolve, reject) => {
            execFile(file, args, { encoding: "utf8", timeout: 8000, windowsHide: true }, (err, stdout) => {
                if (err) reject(err);
                else resolve(stdout || "");
            });
        });
    }

    // mpv that won't run here (missing system files, blocked by antivirus…) means the browser player
    private static works: boolean | null = null;
    public static async probeEnabledAsync(): Promise<boolean> {
        const path = this.mpvPath();
        if (!path) return false;
        if (this.works !== null) return this.works;
        const cached = this.readProbeCache(path);
        if (cached?.ok) {
            this.works = true;
            return true;
        }
        try {
            const stdout = await this.execFileAsync(path, ["--no-config", "--version"]);
            const version = this.parseMpvVersion(stdout);
            if (version) this.cachedMpvVersion = version;
            this.writeProbeCache(path, version);
            this.works = true;
        } catch (err) {
            logger.error(`mpv won't start here, using the browser player: ${err}`);
            this.works = false;
        }
        return this.works;
    }

    public static isEnabled(): boolean {
        const path = this.mpvPath();
        if (!path) return false;
        if (this.works === null) {
            const cached = this.readProbeCache(path);
            if (cached?.ok) {
                this.works = true;
                return true;
            }
            try {
                const stdout = execFileSync(path, ["--no-config", "--version"], { encoding: "utf8", timeout: 8000, windowsHide: true, stdio: "pipe" });
                const version = this.parseMpvVersion(stdout);
                if (version) this.cachedMpvVersion = version;
                this.writeProbeCache(path, version);
                this.works = true;
            } catch (err) {
                logger.error(`mpv won't start here, using the browser player: ${err}`);
                this.works = false;
            }
        }
        return this.works;
    }

    /** The settings switch: on/off take effect at the next start */
    public static setupSetting(
        getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null,
    ): void {
        const senderOpts = { getMainWindow, allowMini: false };
        ipcMain.on(IPC_CHANNELS.MPV_STATUS, (event) => {
            if (!isTrustedIpcSender(event, senderOpts)) {
                logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.MPV_STATUS}.`);
                event.returnValue = { available: false, enabled: false };
                return;
            }
            event.returnValue = { available: this.bundledPath() !== null, enabled: this.isEnabled() };
        });
        ipcMain.on(IPC_CHANNELS.MPV_SET_ENABLED, (event, enabled: boolean) => {
            if (!isTrustedIpcSender(event, senderOpts)) {
                logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.MPV_SET_ENABLED}.`);
                return;
            }
            try {
                if (enabled) unlinkSync(this.offFlag());
                else writeFileSync(this.offFlag(), "1");
            } catch { /* already that way */ }
            logger.info(`mpv player ${enabled ? "on" : "off"} from the next start`);
        });
    }

    private static ensureVideoWindow(): BrowserWindow {
        if (this.videoWindow && !this.videoWindow.isDestroyed()) return this.videoWindow;
        const win = new BrowserWindow({
            show: false,
            frame: false,
            skipTaskbar: true,
            focusable: false,
            resizable: false,
            hasShadow: false,
            // Chromium draws its (empty) page over child windows: it must be see-through so mpv's
            // picture, in a child window of this one, shows
            transparent: true,
            backgroundColor: "#00000000",
            webPreferences: { backgroundThrottling: false },
        });
        // A fixed title lets tiling window managers (Hyprland, Sway…) be told to float it behind Vera
        win.setTitle(VIDEO_TITLE);
        win.on("page-title-updated", (e) => e.preventDefault());
        win.loadURL("about:blank");
        win.setIgnoreMouseEvents(true);
        this.videoWindow = win;
        return win;
    }

    /** Call once the main window exists */
    public static setup(mainWindow: BrowserWindow): void {
        this.mainWindow = mainWindow;
        discardMpvLog(); // (one left by a crash, or by a Vera that kept it)

        const senderOpts = { getMainWindow: () => this.mainWindow, allowMini: false };
        ipcMain.on(IPC_CHANNELS.MPV_SHELL_SEND, (event, raw: string) => {
            if (!isTrustedIpcSender(event, senderOpts)) {
                logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.MPV_SHELL_SEND}.`);
                return;
            }
            try { this.onPageMessage(JSON.parse(raw)); } catch (err) { logger.error(`Bad shell message: ${err}`); }
        });

        this.merged = mergedWanted() && !!user32();
        if (this.merged) return this.setupMerged(mainWindow);

        const videoWindow = this.ensureVideoWindow();

        // The Vera window always stays above the video window, and still gets its own taskbar button
        mainWindow.setParentWindow(videoWindow);
        if (HYPRLAND) useCustomFullScreen(mainWindow, (on) => { void this.hyprFullScreen(on); });
        keepInSwitcher(mainWindow);
        mainWindow.setSkipTaskbar(false);
        this.taskbarPreview = TaskbarPreview.attach(mainWindow, () => this.previewFrame());

        const follow = () => this.followMainWindow();
        for (const event of ["move", "resize", "maximize", "unmaximize", "restore", "enter-full-screen", "leave-full-screen"] as const) {
            mainWindow.on(event as any, follow);
        }
        mainWindow.on("minimize", () => { if (!this.pip) this.videoWindow?.hide(); });
        mainWindow.on("restore", () => {
            if (this.pip) this.setPip(false);
            else if (this.playing) this.videoWindow?.showInactive();
        });
        mainWindow.on("enter-full-screen", () => this.sendVisibility());
        mainWindow.on("leave-full-screen", () => {
            this.sendVisibility();
            this.reseat();
        });
        mainWindow.on("closed", () => this.shutdown());
        app.on("before-quit", () => this.shutdown());

        this.followMainWindow();
    }

    // Merged: Vera is an ordinary top-level window (its own taskbar button, live Alt+Tab, Task View
    // and Discord pictures), so no owner pairing, no still-frame taskbar preview and nothing to follow.
    // The video window is created lazily only when picture-in-picture is opened.
    private static setupMerged(mainWindow: BrowserWindow): void {
        logger.info("Merged window: mpv draws into the Vera window");
        const resize = () => this.fitMpvChild();
        for (const event of ["resize", "maximize", "unmaximize", "restore", "enter-full-screen", "leave-full-screen"] as const) {
            mainWindow.on(event as any, resize);
        }
        mainWindow.on("enter-full-screen", () => this.sendVisibility());
        mainWindow.on("leave-full-screen", () => this.sendVisibility());
        mainWindow.on("restore", () => { if (this.pip) this.setPip(false); });
        mainWindow.on("closed", () => this.shutdown());
        app.on("before-quit", () => this.shutdown());
    }

    // mpv makes its child window once it's started: found by class (it's the only "mpv" window in dx.bi)
    private static findMpvChild(): void {
        const api = user32(), main = this.mainWindow;
        if (!api || !this.mpv || !main || main.isDestroyed() || this.findTimer) return;
        let tries = 0;
        this.findTimer = setInterval(() => {
            if (!this.mpv || main.isDestroyed()) return this.stopFind();
            let inVideo = false;
            let found = BigInt(api.FindWindowExW(hwndOf(main), BigInt(0), "mpv", null));
            if (!found && this.videoWindow && !this.videoWindow.isDestroyed()) {
                found = BigInt(api.FindWindowExW(hwndOf(this.videoWindow), BigInt(0), "mpv", null));
                if (found) inVideo = true;
            }
            if (found) {
                this.mpvChild = found;
                this.stopFind();
                logger.info("Merged window: found mpv's picture");
                if (this.pip && this.videoWindow && !this.videoWindow.isDestroyed() && !inVideo) {
                    this.moveMpvChild(this.videoWindow);
                } else {
                    this.fitMpvChild();
                    this.showMpvChild(this.playing);
                }
            } else if (++tries > 100) {
                logger.warn("Merged window: mpv's picture window never appeared");
                this.stopFind();
            }
        }, 100);
    }

    private static stopFind(): void {
        if (this.findTimer) clearInterval(this.findTimer);
        this.findTimer = null;
    }

    // Bottom of the page's children (the page always paints over it) and the size of the client area.
    // mpv resizes itself with its parent too; this covers the cases its hook misses.
    private static fitMpvChild(): void {
        const api = user32(), child = this.mpvChild;
        if (!api || !child) return;
        const parent = this.pip ? this.videoWindow : this.mainWindow;
        if (!parent || parent.isDestroyed()) return;
        const rect = { left: 0, top: 0, right: 0, bottom: 0 };
        if (!api.GetClientRect(hwndOf(parent), rect)) return;
        api.SetWindowPos(child, HWND_BOTTOM, 0, 0, rect.right, rect.bottom, SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    }

    // Hidden while nothing plays, as the video window was: a see-through theme shows what's behind dx.bi
    private static showMpvChild(on: boolean): void {
        const api = user32(), child = this.mpvChild;
        if (!api || !child) return;
        api.ShowWindow(child, on ? SW_SHOWNA : SW_HIDE);
        if (on) api.SetWindowPos(child, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }

    // Moves mpv's picture between dx.bi and the picture-in-picture window (same process and thread
    // as dx.bi, so mpv's resize hook keeps following it)
    private static moveMpvChild(to: BrowserWindow): void {
        const api = user32(), child = this.mpvChild;
        if (!api || !child || to.isDestroyed()) return;
        api.SetParent(child, hwndOf(to));
        this.fitMpvChild();
        this.showMpvChild(this.playing);
    }

    // Back from full screen, the picture went missing on some PCs: the dx.bi window showed the desktop
    // through where the video should be (a blue wallpaper). Windows treats a window that covers the
    // whole screen specially, and the video window didn't come back from that. It's put back behind
    // dx.bi and shown afresh.
    private static reseat(): void {
        if (HYPRLAND || this.merged) return; // hyprFullScreen puts both windows back itself
        setTimeout(() => {
            const main = this.mainWindow, video = this.videoWindow;
            if (!main || !video || main.isDestroyed() || video.isDestroyed() || this.pip || isFullScreen(main)) return;
            this.followMainWindow();
            if (!this.playing || main.isMinimized()) return;
            video.hide();
            main.setParentWindow(video);
            video.showInactive(); // mpv repaints a window that's shown again
        }, 200);
    }

    private static followMainWindow(): void {
        if (!this.mainWindow || this.mainWindow.isDestroyed() || this.pip) return;
        if (this.merged) return this.fitMpvChild();
        if (!this.videoWindow || this.videoWindow.isDestroyed()) return;
        if (HYPRLAND) return this.hyprFollow(); // in full screen it only checks dx.bi wasn't dragged off
        this.videoWindow.setBounds(this.mainWindow.getContentBounds());
    }

    // Hyprland places XWayland windows itself, and on a scaled monitor its coordinates aren't the X11
    // ones Electron sees, so setBounds lands the video window somewhere else. There Hyprland is asked
    // to put it exactly where it has the dx.bi window.
    // One placement at a time; moves while it runs are caught by the next one. While a video plays the
    // dx.bi window is also watched, as an XWayland window being dragged doesn't always say it moved.
    private static hyprBusy = false;
    private static hyprAgain = false;
    private static hyprWatch: NodeJS.Timeout | null = null;
    private static hyprFollow(): void {
        if (this.hyprBusy) {
            this.hyprAgain = true;
            return;
        }
        this.hyprBusy = true;
        void (async () => {
            for (let tries = this.playing ? 10 : 1; ; ) {
                this.hyprAgain = false;
                const placed = await this.hyprPlace();
                if (this.hyprAgain) continue;
                if (placed || --tries <= 0) break;
                await new Promise((r) => setTimeout(r, 100)); // the video window isn't listed yet
            }
            this.hyprBusy = false;
        })();
    }

    private static async hyprPlace(): Promise<boolean> {
        const mine = ((await hyprJson<HyprClient[]>("clients")) || []).filter((c) => c.pid === process.pid);
        const main = mine.find((c) => c.title !== VIDEO_TITLE), video = mine.find((c) => c.title === VIDEO_TITLE);
        if (!main || !video) return false;
        if (this.pip) return true;
        if (this.mainWindow && isFullScreen(this.mainWindow)) {
            // dx.bi dragged off the full screen video (Super + drag): leave full screen where it's dropped
            const at = this.hyprFullAt;
            if (at && (main.at[0] !== at[0] || main.at[1] !== at[1])) {
                this.hyprDropped = main.at;
                setFullScreen(this.mainWindow, false);
            }
            return true;
        }
        const target = `window = "address:${video.address}"`;
        const steps: string[] = [];
        // on another monitor's workspace it would be drawn at that monitor's scale
        if (video.workspace.id !== main.workspace.id) steps.push(`hl.dsp.window.move({ workspace = "${main.workspace.id}", follow = false, ${target} })`);
        if (video.size[0] !== main.size[0] || video.size[1] !== main.size[1]) steps.push(`hl.dsp.window.resize({ x = ${main.size[0]}, y = ${main.size[1]}, ${target} })`);
        if (video.at[0] !== main.at[0] || video.at[1] !== main.at[1]) steps.push(`hl.dsp.window.move({ x = ${main.at[0]}, y = ${main.at[1]}, ${target} })`);
        await hyprDispatch(...steps);
        return true;
    }

    private static hyprWatchPlayback(on: boolean): void {
        if (on && !this.hyprWatch) this.hyprWatch = setInterval(() => this.hyprFollow(), 120);
        else if (!on && this.hyprWatch) {
            clearInterval(this.hyprWatch);
            this.hyprWatch = null;
        }
    }

    // Full screen on Hyprland: it draws nothing behind a full screen window, so the video window is the
    // one that goes full screen, and the see-through dx.bi window is pinned over it (pinned floating
    // windows are drawn above full screen ones), covering the same monitor. Resize before move: a
    // resize keeps the window's centre.
    private static hyprSaved: { at: [number, number]; size: [number, number] } | null = null;
    private static hyprFullAt: [number, number] | null = null; // where dx.bi was put to cover the monitor
    private static hyprDropped: [number, number] | null = null; // where it was dragged to
    private static async hyprFullScreen(on: boolean): Promise<void> {
        const videoWindow = this.videoWindow;
        if (on && videoWindow && !videoWindow.isVisible()) videoWindow.showInactive();
        const { main, video } = await hyprWindows(on ? 10 : 1);
        if (!main) return;
        const M = `window = "address:${main.address}"`;
        const V = video ? `window = "address:${video.address}"` : null;
        if (on) {
            const monitor = (await hyprJson<HyprMonitor[]>("monitors"))?.find((m) => m.id === main.monitor);
            if (!monitor) return;
            if (!this.hyprSaved) this.hyprSaved = { at: main.at, size: main.size };
            if (V) await hyprDispatch(`hl.dsp.window.fullscreen({ mode = "fullscreen", action = "set", ${V} })`);
            await hyprDispatch(`hl.dsp.window.pin({ action = "enable", ${M} })`);
            await hyprDispatch(`hl.dsp.window.resize({ x = ${Math.round(monitor.width / monitor.scale)}, y = ${Math.round(monitor.height / monitor.scale)}, ${M} })`);
            await hyprDispatch(`hl.dsp.window.move({ x = ${monitor.x}, y = ${monitor.y}, ${M} })`);
            this.hyprFullAt = [monitor.x, monitor.y];
            // Hyprland hands focus to the window that went full screen: the keys (space, F…) belong to dx.bi
            await hyprDispatch(`hl.dsp.focus({ ${M} })`);
        } else {
            this.hyprFullAt = null;
            const dropped = this.hyprDropped;
            this.hyprDropped = null;
            if (V) await hyprDispatch(`hl.dsp.window.fullscreen({ mode = "fullscreen", action = "unset", ${V} })`);
            await hyprDispatch(`hl.dsp.window.pin({ action = "disable", ${M} })`);
            const saved = this.hyprSaved;
            this.hyprSaved = null;
            if (saved) {
                await hyprDispatch(`hl.dsp.window.resize({ x = ${saved.size[0]}, y = ${saved.size[1]}, ${M} })`);
                // dragged out: its old size, where it was dropped (unpinning hands it to the focused monitor)
                const to = dropped || saved.at;
                await hyprDispatch(`hl.dsp.window.move({ x = ${to[0]}, y = ${to[1]}, ${M} })`);
            }
            await hyprDispatch(`hl.dsp.focus({ ${M} })`);
            if (!this.playing) videoWindow?.hide();
            this.hyprFollow();
        }
    }

    private static ensureMpv(): void {
        if (!this.mpv) this.startMpv();
    }

    private static startMpv(): void {
        const path = this.mpvPath();
        // Merged: mpv draws into the dx.bi window itself
        const target = this.merged ? this.mainWindow : this.videoWindow;
        if (!target || target.isDestroyed()) return;
        // gone since Vera started (an antivirus can take it away)
        if (!path) { queueMicrotask(() => this.mpvGone(null, "", "mpv.exe is missing")); return; }
        const handle = target.getNativeWindowHandle();
        const wid = process.platform === "win32" && handle.length >= 8 ? handle.readBigUInt64LE(0).toString() : handle.readUInt32LE(0).toString();
        const pipe = mpvSocketPath(`dxbi-mpv-${RUN_ID}`);

        const args = [
            `--wid=${wid}`,
            `--input-ipc-server=${pipe}`,
            "--idle=yes",
            "--force-window=yes",
            "--no-terminal",
            "--osc=no",
            "--input-default-bindings=no",
            "--input-vo-keyboard=no",
            "--input-cursor=no",
            "--cursor-autohide=no",
            "--keep-open=no",
            "--background-color=#000000",
            "--hwdec=auto-safe",
            "--audio-fallback-to-null=yes", // no sound device (headset unplugged, broken driver): keep playing
            "--volume-max=200", // Stremio's volume slider and shortcuts allow up to 200% (mpv defaults to 130%)
            "--vo=gpu-next",
            // --wid is an X11 window: on a Wayland desktop mpv would otherwise open its own window
            ...(process.platform === "linux" ? ["--gpu-context=x11egl"] : []),
            "--sub-auto=no",
            "--audio-file-auto=no",
            "--ytdl=no",
            "--load-scripts=no",
            "--config=no",
            "--demuxer-max-bytes=300MiB",
            "--demuxer-readahead-secs=60",
            `--user-agent=dx.bi/${app.getVersion()}`,
            // For problem reports, deleted when mpv closes (see MpvLog)
            `--log-file=${openMpvLog()}`,
        ];
        // Development: no window at all (tests on a machine without a display to embed in)
        if (process.env.DXBI_MPV_HEADLESS === "1") args.splice(0, args.length, ...args.filter((a) => !/^--(wid|force-window|vo)=/.test(a)), "--vo=null", "--force-window=no");
        logger.info(`Starting mpv: ${path}`);
        try {
            this.mpv = spawn(path, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        } catch (err) {
            queueMicrotask(() => this.mpvGone(null, pipe, `mpv didn't start: ${err}`));
            return;
        }
        this.mpv.stdout?.on("data", (d) => logger.info(`mpv: ${String(d).trim()}`));
        this.mpv.stderr?.on("data", (d) => logger.warn(`mpv: ${String(d).trim()}`));
        const mpv = this.mpv;
        this.mpv.on("exit", (code) => this.mpvGone(mpv, pipe, `mpv exited (${code})`));
        this.mpv.on("error", (err) => {
            // (without a process id it never started, and no "exit" follows; otherwise it's still running)
            if (mpv.pid === undefined) this.mpvGone(mpv, pipe, `mpv didn't start: ${err}`);
            else logger.warn(`mpv: ${err}`);
        });
        this.connect(pipe, 0);
        if (this.merged) this.findMpvChild();
    }

    /** mpv closed, or never started (null: there was no process at all). A film that was on ends with an error the player shows. */
    private static mpvGone(mpv: ChildProcess | null, pipe: string, why: string): void {
        logger.warn(why);
        if (this.mpv && this.mpv !== mpv) return; // a newer one is running
        const wasOn = this.mpv === mpv && this.playing; // (shutdown() lets go of mpv before it stops it)
        discardMpvLog(true);
        if (pipe && process.platform !== "win32") rmSync(pipe, { force: true });
        this.stopFind();
        this.queue = [];
        for (const answer of this.answers.values()) {
            try { answer({ error: "mpv exited" }); } catch { /* ignore */ }
        }
        this.answers.clear();
        this.mpv = null;
        this.socket = null;
        this.mpvChild = null;
        this.clearTimePosThrottle();
        this.setPlaying(false);
        if (wasOn) this.playerFailed("The video player stopped working. Go back and play it again, or restart Vera.");
    }

    /** Tells the page the video ended with an error (Stremio's player shows the message), and the problem log */
    private static playerFailed(message: string): void {
        void this.mainWindow?.webContents.executeJavaScript("window.veraLog?.add('player', 'mpv')").catch(() => {});
        this.signal("mpv-event-ended", { reason: "error", error: { code: 3, message, critical: true } });
        this.startedFile = null;
        this.sendStartedFile();
    }

    private static connect(pipe: string, attempt: number): void {
        if (!this.mpv) return;
        const socket = connect(pipe);
        let buffer = ""; // per connection: a retry must never mix its bytes with another's
        socket.on("connect", () => {
            if (this.socket) { socket.destroy(); return; } // another attempt got there first
            logger.info("Connected to mpv");
            this.socket = socket;
            // Observations made before mpv was ready, then anything queued
            for (const [name, id] of this.observed) socket.write(JSON.stringify({ command: ["observe_property", id, name] }) + "\n");
            for (const line of this.queue.splice(0)) socket.write(line);
        });
        socket.on("data", (chunk) => {
            if (this.socket !== socket) return;
            buffer += String(chunk);
            let nl;
            while ((nl = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, nl);
                buffer = buffer.slice(nl + 1);
                if (line.trim()) this.onMpvLine(line);
            }
        });
        socket.on("error", () => {
            socket.destroy();
            if (!this.socket && attempt < 50) setTimeout(() => this.connect(pipe, attempt + 1), 100);
        });
        socket.on("close", () => {
            if (this.socket !== socket) return;
            this.socket = null;
            if (this.mpv) setTimeout(() => this.connect(pipe, 0), 200);
        });
    }

    private static command(args: unknown[], answer?: (message: any) => void): void {
        const request_id = ++this.requestId;
        if (answer) this.answers.set(request_id, answer);
        const line = JSON.stringify({ command: args, request_id }) + "\n";
        if (this.socket) this.socket.write(line);
        else this.queue.push(line);
    }

    private static lastTimePosSentAt = 0;
    private static lastTimePosValue = -1;
    private static pendingTimePos: number | null = null;
    private static timePosTimer: NodeJS.Timeout | null = null;

    private static clearTimePosThrottle(): void {
        if (this.timePosTimer) {
            clearTimeout(this.timePosTimer);
            this.timePosTimer = null;
        }
        this.pendingTimePos = null;
        this.lastTimePosSentAt = 0;
        this.lastTimePosValue = -1;
    }

    private static flushPendingTimePos(): void {
        if (this.timePosTimer) {
            clearTimeout(this.timePosTimer);
            this.timePosTimer = null;
        }
        const val = this.pendingTimePos;
        this.pendingTimePos = null;
        if (val !== null) {
            this.lastTimePosSentAt = Date.now();
            this.lastTimePosValue = val;
            this.signal("mpv-prop-change", { name: "time-pos", data: val });
        }
    }

    // The next position goes to the page at once, after the one still waiting
    private static restartTimePosThrottle(): void {
        this.flushPendingTimePos();
        this.lastTimePosSentAt = 0;
        this.lastTimePosValue = -1;
    }

    // What the page knows as mpv's "path": the link it asked for itself, once mpv has started on it. mpv's own
    // property isn't handed out (see ALLOWED_MPV_OBSERVE_PROPS): it can be a file or link the page never named.
    private static requestedFile: string | null = null;
    private static startedFile: string | null = null;
    private static sendStartedFile(): void {
        this.signal("mpv-prop-change", { name: "path", data: this.startedFile });
    }

    private static onMpvLine(line: string): void {
        let msg: any;
        try { msg = JSON.parse(line); } catch { logger.warn(`mpv sent something unreadable: ${line.slice(0, 120)}`); return; }
        const answer = this.answers.get(msg.request_id);
        if (answer) { this.answers.delete(msg.request_id); answer(msg); }
        if (DEBUG && !(msg.event === "property-change" && msg.name === "time-pos")) logger.info(`mpv → ${line.slice(0, 200)}`);
        if (msg.event === "property-change") {
            const val = this.propValue(msg.name, msg.data);
            if (msg.name === "time-pos") {
                if (typeof val === "number") {
                    const now = Date.now();
                    const elapsed = now - this.lastTimePosSentAt;
                    const jumped = this.lastTimePosValue < 0 || Math.abs(val - this.lastTimePosValue) >= 1.5;
                    if (!jumped && elapsed < 200) {
                        this.pendingTimePos = val;
                        if (!this.timePosTimer) {
                            this.timePosTimer = setTimeout(() => this.flushPendingTimePos(), Math.max(1, 200 - elapsed));
                        }
                        return;
                    }
                    if (this.timePosTimer) {
                        clearTimeout(this.timePosTimer);
                        this.timePosTimer = null;
                    }
                    this.pendingTimePos = null;
                    this.lastTimePosSentAt = now;
                    this.lastTimePosValue = val;
                } else {
                    this.clearTimePosThrottle();
                }
            } else if (msg.name === "pause" || msg.name === "seeking") {
                this.restartTimePosThrottle();
            }
            this.signal("mpv-prop-change", { name: msg.name, data: val });
        } else if (msg.event === "start-file") {
            this.restartTimePosThrottle();
            this.startedFile = this.requestedFile;
            this.sendStartedFile();
        } else if (msg.event === "end-file") {
            this.flushPendingTimePos();
            this.clearTimePosThrottle();
            const failed = msg.reason === "error";
            if (failed && this.mainWindow) {
                void this.mainWindow.webContents.executeJavaScript("window.veraLog?.add('player', 'mpv')").catch(() => {});
            }
            if (msg.reason !== "redirect") this.setPlaying(false);
            this.signal("mpv-event-ended", {
                reason: msg.reason,
                error: failed ? { code: 3, message: `Stream failed to load${msg.file_error ? ` (${msg.file_error})` : ""}`, critical: true } : undefined,
            });
            if (msg.reason !== "redirect") {
                this.startedFile = null;
                this.sendStartedFile();
            }
        } else if (msg.event === "file-loaded") {
            this.setPlaying(true);
            this.taskbarPreview?.setPlaying(true);
        } else if (msg.error && msg.error !== "success" && msg.error !== "property unavailable" && msg.request_id) {
            logger.warn(`mpv request ${msg.request_id}: ${msg.error}`);
        }
    }

    // Stremio reads the mpv version as "major.minor" to pick the loadfile argument order
    private static propValue(name: string, data: unknown): unknown {
        if (name === "mpv-version" && typeof data === "string") {
            const m = /(\d+\.\d+(?:\.\d+)?)/.exec(data);
            return m ? m[1] : data;
        }
        return data;
    }

    private static setPlaying(playing: boolean): void {
        this.playing = playing;
        if (!playing) this.taskbarPreview?.setPlaying(false);
        if (HYPRLAND) this.hyprWatchPlayback(playing);
        if (!playing && this.pip) this.setPip(false);
        if (this.merged) {
            if (playing && !this.mpvChild) this.findMpvChild();
            this.showMpvChild(playing);
            this.fitMpvChild();
            return;
        }
        if (!this.videoWindow || !this.mainWindow) return;
        if (playing && !this.mainWindow.isMinimized()) {
            this.followMainWindow();
            this.videoWindow.showInactive();
            // started while already full screen: the new video window has to take it over
            if (HYPRLAND && isFullScreen(this.mainWindow)) void this.hyprFullScreen(true);
        } else if (!playing) {
            this.videoWindow.hide();
        }
    }

    // ---- The page's side of the transport ----

    private static onPageMessage(msg: { type: number; args?: unknown[] }): void {
        if (msg.type === INIT) {
            const properties = [
                [0, "shellVersion", 0, `${this.appVersion()} (dx.bi)`],
                [0, "gpuVideoProcessing", 0, "false"],
                [0, "nativeAssSubtitles", 0, "false"],
                [0, "cacheDirectoryPicker", 0, "false"],
                [0, "nativeInterfaceScale", 0, "false"],
            ];
            this.toPage({ id: 0, type: INIT, data: { transport: { properties } } });
            this.sendVisibility();
            return;
        }
        if (msg.type !== INVOKE_METHOD || !Array.isArray(msg.args)) return;
        const [method, data] = msg.args as [string, any];
        switch (method) {
            case "mpv-command": {
                const args = validateMpvCommand(data);
                if (!args) {
                    logger.warn(`Blocked disallowed mpv-command: ${Array.isArray(data) ? String(data[0]) : String(data)}`);
                    break;
                }
                this.ensureMpv();
                if (args[0] === "loadfile") {
                    this.requestedFile = String(args[1]);
                    this.taskbarPreview?.setPlaying(false);
                    this.setPlaying(true);
                }
                if (args[0] === "stop") this.setPlaying(false);
                this.command(args);
                break;
            }
            case "mpv-set-prop": {
                if (!Array.isArray(data) || data.length < 2) break;
                const validated = validateMpvSetProp(data[0], data[1]);
                if (!validated) {
                    logger.warn(`Blocked disallowed mpv-set-prop: ${String(data[0])}`);
                    break;
                }
                this.command(["set_property", validated.name, this.subtitleStyle.property(validated.name, validated.value)]);
                break;
            }
            case "dxbi-subtitle-style":
                this.subtitleStyle.apply(data);
                break;
            case "mpv-observe-prop": {
                const name = validateMpvObserveProp(data);
                if (!name) {
                    logger.warn(`Blocked invalid mpv-observe-prop: ${String(data)}`);
                    break;
                }
                if (this.observed.has(name)) {
                    // Already observed: Stremio expects the current value again (a new player screen)
                    if (this.socket) {
                        this.refetch(name);
                        break;
                    }
                } else {
                    const id = this.observed.size + 1;
                    this.observed.set(name, id);
                    if (this.socket) {
                        this.socket.write(JSON.stringify({ command: ["observe_property", id, name] }) + "\n");
                        break;
                    }
                }
                if (name === "mpv-version" && this.cachedMpvVersion) {
                    this.signal("mpv-prop-change", { name: "mpv-version", data: this.cachedMpvVersion });
                }
                break;
            }
            case "dxbi-shaders": {
                this.ensureMpv();
                // dx.bi's picture enhancement: mpv user shaders (GLSL hooks) sent as text, loaded from files
                const shaders = Array.isArray(data) ? (data as { name: string; source: string }[]).slice(0, 16) : [];
                const dir = join(app.getPath("userData"), "shaders");
                mkdirSync(dir, { recursive: true });
                const paths: string[] = [];
                for (const item of shaders) {
                    if (!item || typeof item.name !== "string" || typeof item.source !== "string") continue;
                    const safeBase = item.name.replace(/[^\w-]/g, "_").slice(0, 64) || "shader";
                    const file = resolveContainedPath(dir, `${safeBase}.glsl`);
                    if (!file) continue;
                    writeFileSync(file, item.source.slice(0, 256 * 1024));
                    paths.push(file);
                }
                this.command(["set_property", "glsl-shaders", paths]);
                break;
            }
            case "dxbi-pip":
                this.ensureMpv();
                this.setPip(!this.pip);
                break;
            case "dxbi-measure-bars":
                this.ensureMpv();
                this.measureBars().then((bars) => this.signal("dxbi-bars", bars)).catch(() => this.signal("dxbi-bars", null));
                break;
            case "dxbi-warm":
                this.ensureMpv();
                break;
            case "win-set-visibility":
                if (data && typeof data.fullscreen === "boolean" && this.mainWindow) setFullScreen(this.mainWindow, data.fullscreen);
                break;
            case "quit":
                app.quit();
                break;
            default:
                // Discord, cache folder, interface scale and update notices are handled by dx.bi itself
                break;
        }
    }

    // Picture-in-picture: the video window shrinks into a corner, on top of everything, while dx.bi
    // minimizes. Bringing dx.bi back (taskbar, Alt+Tab) puts the video back behind it.
    private static pip = false;
    private static setPip(on: boolean): void {
        const main = this.mainWindow;
        if (!main || main.isDestroyed() || on === this.pip || (on && !this.playing)) return;
        const video = on ? this.ensureVideoWindow() : this.videoWindow;
        if (!video || video.isDestroyed()) {
            if (!on) this.pip = false;
            return;
        }
        this.pip = on;
        if (on) {
            const area = screen.getDisplayMatching(main.getBounds()).workArea;
            const width = Math.round(area.width * 0.28);
            const height = Math.round(width * 9 / 16);
            if (!this.merged) main.setParentWindow(null); // the video window no longer drags dx.bi along
            video.setAlwaysOnTop(true, "floating");
            video.setBounds({ x: area.x + area.width - width - 24, y: area.y + area.height - height - 24, width, height });
            video.showInactive();
            if (this.merged) this.moveMpvChild(video); // the picture goes into the little window
            this.showHandle();
            main.minimize();
        } else {
            this.hideHandle();
            video.setAlwaysOnTop(false);
            if (main.isMinimized()) main.restore();
            if (this.merged) {
                video.hide();
                this.moveMpvChild(main); // the picture comes back into dx.bi
            } else {
                main.setParentWindow(video);
                this.followMainWindow();
                if (this.playing) video.showInactive();
            }
        }
        this.signal("dxbi-pip", { active: on });
    }

    // The handle over the little video (see PIP_HANDLE), made the first time it's needed
    private static showHandle(): void {
        const video = this.videoWindow;
        if (!video) return;
        if (!this.handle || this.handle.isDestroyed()) {
            const handle = new BrowserWindow({
                show: false,
                frame: false,
                transparent: true,
                backgroundColor: "#00000000",
                parent: video, // owned by the video window: always just above it
                skipTaskbar: true,
                resizable: false,
                minimizable: false,
                maximizable: false,
                fullscreenable: false,
                hasShadow: false,
                webPreferences: { sandbox: true, contextIsolation: true },
            });
            handle.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(PIP_HANDLE));
            handle.webContents.on("page-title-updated", (e, title) => {
                e.preventDefault();
                this.onHandle(/^([a-z]+)-\d+$/.exec(title)?.[1] || "");
            });
            this.handle = handle;
        }
        this.handle.setAlwaysOnTop(true, "floating");
        this.handle.setBounds(video.getBounds());
        this.handle.show();
    }

    private static hideHandle(): void {
        this.stopDrag();
        if (this.handle && !this.handle.isDestroyed()) this.handle.hide();
    }

    private static onHandle(what: string): void {
        const video = this.videoWindow;
        if (!this.pip || !video) return;
        if (what === "back") this.setPip(false);
        else if (what === "pause") this.command(["cycle", "pause"]);
        else if (what === "end") this.stopDrag();
        else if (what === "drag") {
            // The video follows the pointer (polled here, so a quick flick that leaves the handle still
            // moves it all the way), worked out from where the drag started with the size held
            this.stopDrag();
            const { x, y } = screen.getCursorScreenPoint();
            const bounds = video.getBounds();
            const follow = () => {
                if (!this.drag || !this.pip || video.isDestroyed()) return this.stopDrag();
                const p = screen.getCursorScreenPoint();
                const next = { ...this.drag.bounds, x: Math.round(this.drag.bounds.x + p.x - this.drag.x), y: Math.round(this.drag.bounds.y + p.y - this.drag.y) };
                const now = video.getBounds();
                if (now.x === next.x && now.y === next.y) return;
                video.setBounds(next);
                this.handle?.setBounds(next);
            };
            this.drag = { x, y, bounds, timer: setInterval(follow, 16) };
        }
    }

    private static stopDrag(): void {
        if (this.drag) clearInterval(this.drag.timer);
        this.drag = null;
    }

    private static async previewFrame(): Promise<Electron.NativeImage | null> {
        const file = join(privateDir(), `dxbi-taskbar-${RUN_ID}.jpg`);
        try {
            // A minimized mpv window can shrink its render surface to 64x64. Capture the
            // source frame with subtitles so the taskbar keeps a useful picture in that state.
            if (!await this.request(["screenshot-to-file", file, "subtitles"])) return null;
            const image = nativeImage.createFromPath(file);
            return image.isEmpty() ? null : image;
        } finally {
            try { unlinkSync(file); } catch { /* no frame, or already gone */ }
        }
    }

    // Black bars baked into the picture, as fractions of each side: from a small snapshot of the
    // frame mpv is showing (works with hardware decoding, unlike pixel reads in the page)
    private static async measureBars(): Promise<{ t: number; b: number; l: number; r: number } | null> {
        const file = join(privateDir(), `dxbi-frame-${RUN_ID}.jpg`);
        const done = await this.request(["screenshot-to-file", file, "video"]);
        if (!done) return null;
        const image = nativeImage.createFromPath(file);
        try { unlinkSync(file); } catch { /* already gone */ }
        if (image.isEmpty()) return null;
        const small = image.resize({ width: 320, quality: "good" });
        const { width: w, height: h } = small.getSize();
        const px = small.toBitmap(); // BGRA
        const lit = (i: number) => px[i + 2] * 0.2126 + px[i + 1] * 0.7152 + px[i] * 0.0722 > 28;
        const row = (y: number) => { let n = 0; for (let x = 0; x < w; x++) if (lit((y * w + x) * 4)) n++; return n > w * 0.02; };
        const col = (x: number) => { let n = 0; for (let y = 0; y < h; y++) if (lit((y * w + x) * 4)) n++; return n > h * 0.02; };
        let t = 0; while (t < h && !row(t)) t++;
        if (t >= h) return null; // a black frame tells us nothing
        let b = 0; while (b < h && !row(h - 1 - b)) b++;
        let l = 0; while (l < w && !col(l)) l++;
        let r = 0; while (r < w && !col(w - 1 - r)) r++;
        if (h - t - b < h * 0.35 || w - l - r < w * 0.35) return null; // mostly dark: can't trust it
        return { t: t / h, b: b / h, l: l / w, r: r / w };
    }

    // A command whose answer matters: resolves true when mpv says it worked
    private static request(args: unknown[]): Promise<boolean> {
        return new Promise((resolve) => {
            const socket = this.socket;
            if (!socket) { resolve(false); return; }
            const id = ++this.requestId;
            let buffer = "";
            const timer = setTimeout(() => { socket.off("data", listener); resolve(false); }, 5000);
            const listener = (chunk: Buffer) => {
                buffer += String(chunk);
                for (const line of buffer.split("\n")) {
                    if (!line.includes(`"request_id":${id}`)) continue;
                    clearTimeout(timer);
                    socket.off("data", listener);
                    try { resolve(JSON.parse(line).error === "success"); } catch { resolve(false); }
                    return;
                }
            };
            socket.on("data", listener);
            socket.write(JSON.stringify({ command: args, request_id: id }) + "\n");
        });
    }

    // The app's own version (the file the updater reads; app.getVersion() is Electron's in development)
    private static appVersion(): string {
        try { return readFileSync(join(__dirname, "..", "..", "version"), "utf8").trim(); } catch { return app.getVersion(); }
    }

    // Re-send a property's value as a change, for a player screen that observes it again
    private static refetch(name: string): void {
        if (!this.socket) return;
        this.command(["get_property", name], (msg) => {
            if (msg.error === "success") this.signal("mpv-prop-change", { name, data: this.propValue(name, msg.data) });
        });
    }

    private static sendVisibility(): void {
        const fullscreen = !!this.mainWindow && isFullScreen(this.mainWindow);
        this.signal("win-visibility-changed", { visible: true, visibility: 1, isFullscreen: fullscreen });
    }

    private static signal(name: string, data: unknown): void {
        this.toPage({ id: 0, type: SIGNAL, args: [name, data] });
    }

    private static sent = 0;
    private static toPage(msg: unknown): void {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
        if (DEBUG && ++this.sent % 25 === 0) logger.info(`sent ${this.sent} messages to the page (crashed: ${this.mainWindow.webContents.isCrashed()}, url: ${this.mainWindow.webContents.getURL().slice(0, 60)})`);
        this.mainWindow.webContents.send(IPC_CHANNELS.MPV_SHELL_EVENT, JSON.stringify(msg));
    }

    private static shutdown(): void {
        this.clearTimePosThrottle();
        this.stopFind();
        this.mpvChild = null;
        this.taskbarPreview?.dispose();
        this.taskbarPreview = null;
        this.hyprWatchPlayback(false);
        try { this.socket?.write(JSON.stringify({ command: ["quit"] }) + "\n"); } catch { /* gone */ }
        const mpv = this.mpv;
        this.mpv = null;
        // gone at once: an update installing next must be able to replace mpv.exe
        if (mpv) { try { mpv.kill(); } catch { /* gone */ } }
        discardMpvLog();
        this.stopDrag();
        if (this.handle && !this.handle.isDestroyed()) this.handle.destroy();
        this.handle = null;
        if (this.videoWindow && !this.videoWindow.isDestroyed()) this.videoWindow.destroy();
        this.videoWindow = null;
    }
}
