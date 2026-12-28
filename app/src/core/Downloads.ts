import { app, BrowserWindow, dialog, ipcMain, net, powerSaveBlocker, shell } from "electron";
import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { AddressInfo } from "net";
import { createHash, randomBytes } from "crypto";
import { createReadStream, existsSync, promises as fsp, readFileSync, statSync, writeFileSync } from "fs";
import { basename, dirname, extname, join, resolve, sep } from "path";
import { homedir } from "os";
import { execFile, type ExecFileOptionsWithStringEncoding } from "child_process";
import { promisify } from "util";
import { IPC_CHANNELS } from "../constants";
import StreamingServer from "../utils/StreamingServer";
import { getLogger } from "../utils/logger";
import { isSafeHttpUrl, isSafeLocalPath } from "../utils/Security";
import { isPrivateHost } from "../utils/WebSecurity";
import { assertTrustedIpcSender } from "../utils/IpcSender";
import { veraStreamAdultMarked } from "../utils/StreamSafety";

const logger = getLogger("Downloads");

/**
 * Films and episodes saved to watch offline. The page (dx.bi's plugin)
 * picks the stream; this downloads it into the chosen folder (resuming after a dropped connection
 * or a restart), saves its subtitles and artwork beside it, and serves the files back to Stremio's
 * player from 127.0.0.1 so they play with no internet at all.
 *
 * Debrid and direct links are plain HTTP files. A torrent is read in full through the local
 * streaming server (server.js), which fetches its pieces as they're asked for.
 */

type State = "queued" | "downloading" | "paused" | "done" | "failed";

interface Subtitle { lang: string; url?: string; file?: string; embedded?: boolean }

interface Entry {
    id: string;
    type: string;
    metaId: string;
    videoId: string;
    name: string;
    /** "S1 E3 · The Title" for an episode, "" for a film */
    episode: string;
    season: number | null;
    number: number | null;
    year: string;
    poster: string;
    background: string;
    /** what was picked, for the list: "1080p · Blu-ray", the provider, the release's file name */
    quality: string;
    provider: string;
    filename: string;
    url: string;
    headers: Record<string, string>;
    torrent: { infoHash: string; fileIdx: number | null; sources: string[]; server: string } | null;
    /** where the player's progress and library entry go (Stremio's own player route) */
    link: { streamTransportUrl: string; metaTransportUrl: string };
    file: string;
    size: number;
    received: number;
    state: State;
    error: string;
    subtitles: Subtitle[];
    art: { poster?: string; background?: string };
    addedAt: number;
    doneAt: number;
    watchedAt: number;
    /** the video's own subtitle tracks have been copied out beside it */
    embedded?: boolean;
    /** the Stremio account it was downloaded on: "" signed out, null from before Vera kept it */
    account: string | null;
    /** what Vera's 18+ check said of the title when it was added ("legacy": from before it was kept) */
    veraAdult: AdultMark;
    /** The title, its aliases and the selected episode's name that can legitimately occur in a release. */
    veraAdultTitle?: string;
    veraAdultAllowed?: boolean;
}

type AdultMark = "clean" | "adult" | "legacy";

interface Settings {
    folder: string;
    /** what an episode, season or film button downloads: "ask" each time, or a quality */
    quality: string;
    /** "off", "finished" (straight after), "day" (a day after) */
    autoDelete: string;
    parallel: number;
}

const VIDEO_TYPES: Record<string, string> = {
    ".mkv": "video/x-matroska", ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm",
    ".avi": "video/x-msvideo", ".ts": "video/mp2t", ".mov": "video/quicktime",
};

function defaultFolder(): string {
    let videos = "";
    try { videos = app.getPath("videos"); } catch { /* not on every Linux desktop */ }
    return join(videos || join(homedir(), "Videos"), "dx.bi");
}

/** A name that's safe as a file or folder name on Windows, macOS and Linux */
function safeName(s: string): string {
    const clean = String(s || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
    return clean.slice(0, 120) || "Untitled";
}

function str(v: unknown, max = 2000): string {
    return typeof v === "string" ? v.slice(0, max) : "";
}

const adultMark = (v: unknown): AdultMark => (v === "clean" || v === "adult" ? v : "legacy");

const blockedMessage = "This file doesn't match the title. Pick a different stream.";
type DownloadTitle = Pick<Entry, "name" | "episode" | "veraAdult" | "veraAdultTitle" | "veraAdultAllowed">;

function blockedFile(e: DownloadTitle, url: string, filename: string): boolean {
    const adult = e.veraAdult === "adult" && e.veraAdultAllowed === true;
    if (e.veraAdult === "adult" && !adult) return true;
    return veraStreamAdultMarked({ url, behaviorHints: { filename } }, {
        name: e.veraAdultTitle || [e.name, e.episode].filter(Boolean).join("\n"), adult,
    });
}

/** An account id as the page gives it, or null for anything that isn't one */
const accountId = (v: unknown): string | null => (typeof v === "string" && v.length <= 200 ? v : null);

/**
 * Forgets the links an entry was downloaded with: debrid and addon links carry the account's keys.
 * (Subtitles keep their places: the page asks for them by number.) Returns whether there were any.
 */
function scrubSecrets(e: Entry): boolean {
    const had = !!e.url || Object.keys(e.headers || {}).length > 0 || !!e.link?.streamTransportUrl
        || (e.subtitles || []).some((s) => s.url) || !!e.torrent?.sources?.length;
    e.url = "";
    e.headers = {};
    if (e.link) e.link.streamTransportUrl = "";
    for (const s of e.subtitles || []) delete s.url;
    if (e.torrent) e.torrent.sources = [];
    return had;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const SENSITIVE_REDIRECT_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);
const MAX_DOWNLOAD_REDIRECTS = 10;
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024;
const MAX_ART_BYTES = 10 * 1024 * 1024;

/** Restrict torrent.server to loopback (127.0.0.1 / localhost / [::1]) HTTP(S) origins only. */
export function normalizeTorrentServer(raw: unknown): string | null {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) return "http://127.0.0.1:11470";
    try {
        const parsed = new URL(text);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
        if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
        if (parsed.pathname && parsed.pathname !== "/") return null;
        return parsed.origin;
    } catch {
        return null;
    }
}

function isPathInsideDir(candidate: string, baseDir: string): boolean {
    if (!isSafeLocalPath(candidate) || !isSafeLocalPath(baseDir)) return false;
    const root = resolve(baseDir);
    const target = resolve(candidate);
    const prefix = root.endsWith(sep) ? root : root + sep;
    return target === root || target.startsWith(prefix);
}

/**
 * Throws for an address on this computer or the home network, by name or by what the name resolves to.
 * (The request looks the name up again, so a server that changes its answer in between isn't caught.)
 */
async function refusePrivateHost(url: URL): Promise<void> {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let addresses = [host];
    if (!isPrivateHost(host)) {
        // (a name only a proxy can look up fails here and is left to the request itself)
        const found = await net.resolveHost(host).catch(() => null);
        addresses = found ? found.endpoints.map((e) => e.address) : [];
    }
    if (addresses.some((a) => isPrivateHost(a))) throw new Error("Refusing an address on this computer or the home network.");
}

/** A response's body, or an error as soon as it's larger than max */
async function readCapped(res: Response, max: number): Promise<Buffer> {
    const tooBig = () => new Error(`Refusing a file over ${max / 1024 / 1024} MB.`);
    if (Number(res.headers.get("content-length")) > max) {
        await res.body?.cancel();
        throw tooBig();
    }
    const reader = res.body?.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
            await reader.cancel();
            throw tooBig();
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
}

/**
 * Safe net.fetch wrapper: enforces http(s)-only schemes, optional loopback or public-only restriction, never sends
 * the app's own cookies or logins, and strips sensitive headers on cross-origin redirects.
 */
async function safeNetFetch(
    rawUrl: string,
    options: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
        signal?: AbortSignal;
        loopbackOnly?: boolean;
        publicOnly?: boolean;
        bypassCustomProtocolHandlers?: boolean;
        maxRedirects?: number;
        video?: Entry;
    } = {},
): Promise<{ response: Response; finalUrl: string }> {
    const maxRedirects = options.maxRedirects ?? MAX_DOWNLOAD_REDIRECTS;
    if (!isSafeHttpUrl(rawUrl)) {
        throw new Error(`Refusing non-HTTP(S) download URL.`);
    }
    let currentUrl = new URL(rawUrl);
    if (options.loopbackOnly && !LOOPBACK_HOSTS.has(currentUrl.hostname.toLowerCase())) {
        throw new Error(`Refusing non-loopback streaming server URL.`);
    }

    let method = options.method || "GET";
    let body = options.body;
    const headers: Record<string, string> = { ...(options.headers || {}) };

    for (let hop = 0; hop <= maxRedirects; hop++) {
        if (options.video && blockedFile(options.video, currentUrl.toString(), options.video.filename)) {
            throw Object.assign(new Error(blockedMessage), { fatal: true });
        }
        if (options.publicOnly) await refusePrivateHost(currentUrl);
        const res = await net.fetch(currentUrl.toString(), {
            method,
            headers,
            body,
            signal: options.signal,
            redirect: "manual",
            credentials: "omit",
            ...(options.bypassCustomProtocolHandlers ? { bypassCustomProtocolHandlers: true } : {}),
        } as RequestInit);

        if (res.status >= 300 && res.status < 400) {
            const location = res.headers.get("location");
            if (!location) return { response: res, finalUrl: currentUrl.toString() };
            res.body?.cancel().catch(() => { /* ignore */ });
            let nextUrl: URL;
            try {
                nextUrl = new URL(location, currentUrl);
            } catch {
                throw new Error("Invalid redirect URL.");
            }
            if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
                throw new Error(`Refusing redirect to non-HTTP(S) protocol: ${nextUrl.protocol}`);
            }
            if (options.loopbackOnly && !LOOPBACK_HOSTS.has(nextUrl.hostname.toLowerCase())) {
                throw new Error("Refusing redirect off loopback streaming server.");
            }
            if (nextUrl.origin !== currentUrl.origin) {
                for (const key of Object.keys(headers)) {
                    if (SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
                        delete headers[key];
                    }
                }
            }
            if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
                method = "GET";
                body = undefined;
            }
            currentUrl = nextUrl;
            continue;
        }

        return { response: res, finalUrl: res.url || currentUrl.toString() };
    }

    throw new Error("Too many redirects while downloading.");
}

/** What to tell the viewer when the disk itself refuses a file ("" for anything else): trying again won't help */
function diskProblem(err: any): string {
    if (err?.code === "ENOSPC" || err?.code === "EDQUOT") return "The disk is full. Free some space, then try again.";
    if (err?.code === "EACCES" || err?.code === "EPERM" || err?.code === "EROFS") return "Vera isn't allowed to save in the downloads folder. Choose another one in Downloads → Settings.";
    return "";
}

class DownloadsImpl {
    private entries: Entry[] = [];
    private settings: Settings = { folder: defaultFolder(), quality: "ask", autoDelete: "off", parallel: 2 };
    private running = new Map<string, AbortController>();
    /** settles once a running entry has let go of its files */
    private letGo = new Map<string, Promise<void>>();
    private speeds = new Map<string, { bytes: number; at: number; rate: number }>();
    private indexPath = "";
    private settingsPath = "";
    private artDir = "";
    private server: Server | null = null;
    private port = 0;
    private token = randomBytes(12).toString("hex");
    private saveTimer: NodeJS.Timeout | null = null;
    private sendTimer: NodeJS.Timeout | null = null;
    private blocker = -1;
    /** the account whose downloads show (null: the page has never said, so only those that belong to nobody do) */
    private account: string | null = null;
    private getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null = () => null;

    setup(getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null): void {
        this.getMainWindow = getMainWindow;
        const data = app.getPath("userData");
        this.indexPath = join(data, "downloads.json");
        this.settingsPath = join(data, "downloads-settings.json");
        this.artDir = join(data, "download-art");
        try {
            const loaded = JSON.parse(readFileSync(this.settingsPath, "utf8"));
            if (loaded && typeof loaded === "object") {
                if (isSafeLocalPath(loaded.folder)) this.settings.folder = loaded.folder.trim();
                if (typeof loaded.quality === "string" && /^(ask|best|2160|1080|720|small)$/.test(loaded.quality)) this.settings.quality = loaded.quality;
                if (typeof loaded.autoDelete === "string" && /^(off|finished|day)$/.test(loaded.autoDelete)) this.settings.autoDelete = loaded.autoDelete;
                if (typeof loaded.parallel === "number" && loaded.parallel >= 1 && loaded.parallel <= 4) this.settings.parallel = Math.round(loaded.parallel);
                this.account = accountId(loaded.account);
            }
        } catch { /* first time */ }
        try {
            const saved = JSON.parse(readFileSync(this.indexPath, "utf8"));
            if (Array.isArray(saved)) this.entries = saved.filter((e) => e && typeof e.id === "string");
        } catch { /* nothing yet */ }
        // whatever was running when dx.bi closed carries on where its file got to
        let scrubbed = false;
        for (const e of this.entries) {
            e.account = accountId(e.account);
            e.veraAdult = adultMark(e.veraAdult);
            // (finished downloads from before their links were forgotten)
            if (e.state === "done" && scrubSecrets(e)) scrubbed = true;
            if (e.state === "downloading") e.state = "queued";
            if (e.state !== "done" && e.file && existsSync(e.file)) e.received = statSync(e.file).size;
            // a finished file someone deleted by hand is gone from the list too
            if (e.state === "done" && e.file && !existsSync(e.file)) {
                e.state = "failed";
                e.error = "The file is gone from the downloads folder.";
            }
        }
        if (scrubbed) this.saveNow();
        this.startServer();
        this.initIPC(getMainWindow);
        // (downloads from before subtitles were copied out of the video: done now, one at a time)
        setTimeout(async () => {
            for (const e of [...this.entries]) {
                if (e.state !== "done" || e.embedded || !this.entries.includes(e) || this.running.has(e.id)) continue;
                const control = new AbortController();
                this.running.set(e.id, control);
                const work = this.extractEmbedded(e, control.signal);
                this.letGo.set(e.id, work);
                await work;
                this.running.delete(e.id);
                this.letGo.delete(e.id);
            }
        }, 8000);
        this.sweep();
        setInterval(() => this.sweep(), 30 * 60 * 1000);
        setTimeout(() => this.pump(), 4000);
    }

    // ---------------------------------------------------------------------------------------------
    // The page's side

    private initIPC(getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null): void {
        const senderOpts = { getMainWindow, allowMini: false };
        ipcMain.handle(IPC_CHANNELS.DL_LIST, (event) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.DL_LIST);
            return this.list();
        });
        ipcMain.handle(IPC_CHANNELS.DL_ADD, (event, spec: unknown) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.DL_ADD);
            return this.add(spec);
        });
        ipcMain.handle(IPC_CHANNELS.DL_ACTION, (event, action: unknown, id: unknown) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.DL_ACTION);
            return this.action(str(action), str(id));
        });
        ipcMain.handle(IPC_CHANNELS.DL_SETTINGS, (event, changes: unknown) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.DL_SETTINGS);
            return this.updateSettings(changes, false);
        });
        ipcMain.handle(IPC_CHANNELS.DL_ACCOUNT, (event, id: unknown) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.DL_ACCOUNT);
            return this.setAccount(id);
        });
        ipcMain.handle(IPC_CHANNELS.DL_PICK_FOLDER, async (event) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.DL_PICK_FOLDER);
            const win = BrowserWindow.fromWebContents(event.sender);
            const options: Electron.OpenDialogOptions = { title: "Choose where downloads go", defaultPath: this.settings.folder, properties: ["openDirectory", "createDirectory"] };
            const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
            if (result.canceled || !result.filePaths[0]) return this.publicSettings();
            const picked = result.filePaths[0].trim();
            if (!isSafeLocalPath(picked)) {
                logger.warn(`Refusing unsafe download folder (UNC or non-local path): ${picked}`);
                return this.publicSettings();
            }
            return this.updateSettings({ folder: picked }, true);
        });
    }

    private async publicSettings() {
        return { ...this.settings, defaultFolder: defaultFolder(), free: await this.freeSpace(this.settings.folder) };
    }

    private async updateSettings(changes: unknown, allowFolderChange = false) {
        const c = (changes && typeof changes === "object" ? changes : {}) as Record<string, unknown>;
        if (allowFolderChange && isSafeLocalPath(c.folder)) this.settings.folder = c.folder.trim();
        else if (!allowFolderChange && c.folder !== undefined) logger.warn("Rejected attempt to change download folder directly via DL_SETTINGS IPC.");
        if (typeof c.quality === "string" && /^(ask|best|2160|1080|720|small)$/.test(c.quality)) this.settings.quality = c.quality;
        if (typeof c.autoDelete === "string" && /^(off|finished|day)$/.test(c.autoDelete)) this.settings.autoDelete = c.autoDelete;
        if (typeof c.parallel === "number" && c.parallel >= 1 && c.parallel <= 4) this.settings.parallel = Math.round(c.parallel);
        await this.saveSettings();
        this.sweep();
        this.pump();
        return this.publicSettings();
    }

    private async saveSettings(): Promise<void> {
        await fsp.writeFile(this.settingsPath, JSON.stringify({ ...this.settings, account: this.account }, null, 2))
            .catch((err) => logger.warn(`Couldn't save the downloads settings (kept until Vera closes): ${err}`));
    }

    /** Whether an account may see an entry. One from before accounts were kept belongs to whoever is signed in. */
    private owns(e: Entry, account = this.account): boolean {
        return e.account === null || e.account === account;
    }

    /**
     * The account signed in now ("" when signed out). The others' downloads leave the list and can't be
     * played, and their links are forgotten, so their unfinished ones stop. No file is deleted: signing
     * back in shows them again.
     */
    private async setAccount(id: unknown): Promise<boolean> {
        const account = accountId(id);
        if (account === null) return false;
        if (account === this.account) return true;
        this.account = account;
        for (const e of this.entries) {
            if (e.account === null) {
                if (account) e.account = account;
                continue;
            }
            if (this.owns(e)) continue;
            scrubSecrets(e);
            if (e.state === "queued" || e.state === "downloading" || e.state === "paused") {
                // (a torrent can carry on later: it has no link to lose)
                e.state = e.torrent ? "paused" : "failed";
                e.error = e.torrent ? "" : "Stopped when the account changed. Download it again from the title's page.";
                this.running.get(e.id)?.abort();
            }
        }
        this.saveNow();
        await this.saveSettings();
        this.changed();
        this.pump();
        return true;
    }

    /** Free bytes where downloads go (the nearest folder that exists) */
    private async freeSpace(folder: string): Promise<number> {
        let dir = folder;
        while (dir && !existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
        try {
            const s = await fsp.statfs(dir);
            return s.bavail * s.bsize;
        } catch {
            return -1;
        }
    }

    /** What the page shows: everything but the links themselves (a debrid link carries its key) */
    list() {
        const base = `http://127.0.0.1:${this.port}/${this.token}`;
        return this.entries.filter((e) => this.owns(e)).map((e) => ({
            id: e.id, type: e.type, metaId: e.metaId, videoId: e.videoId, name: e.name, episode: e.episode,
            season: e.season, number: e.number, year: e.year, quality: e.quality, provider: e.provider, filename: e.filename,
            torrent: !!e.torrent, size: e.size, received: e.received, state: e.state, error: e.error,
            speed: this.speeds.get(e.id)?.rate || 0,
            file: e.file, addedAt: e.addedAt, doneAt: e.doneAt, watchedAt: e.watchedAt,
            poster: e.art.poster ? `${base}/${encodeURIComponent(e.id)}/art/poster` : e.poster,
            background: e.art.background ? `${base}/${encodeURIComponent(e.id)}/art/background` : e.background,
            link: e.link, account: e.account ?? "", veraAdult: e.veraAdult,
            play: e.state === "done" ? {
                url: `${base}/${encodeURIComponent(e.id)}/video${extname(e.file) || ".mkv"}`,
                subtitles: e.subtitles.map((s, i) => s.file ? { lang: s.lang, url: `${base}/${encodeURIComponent(e.id)}/sub/${i}`, embedded: !!s.embedded } : null).filter(Boolean),
            } : null,
        }));
    }

    /** A download is added for the account that's signed in, once the page has said which one that is */
    private isCurrent(account: string | null): boolean {
        return account === this.account;
    }

    private add(spec: unknown) {
        const s = (spec && typeof spec === "object" ? spec : {}) as Record<string, any>;
        const metaId = str(s.metaId, 300);
        const videoId = str(s.videoId, 300) || metaId;
        const url = str(s.url, 4000);
        const t = s.torrent && typeof s.torrent === "object" ? s.torrent : null;
        const safeTorrentServer = t ? normalizeTorrentServer(str(t.server)) : null;
        if (t && !safeTorrentServer) {
            return { ok: false, error: "Invalid streaming server address." };
        }
        if (!metaId || (!isSafeHttpUrl(url) && !(t && /^[a-f0-9]{40}$/i.test(str(t.infoHash))))) {
            return { ok: false, error: "That stream can't be downloaded." };
        }
        const title: DownloadTitle = {
            name: str(s.name, 300) || "Untitled", episode: str(s.episode, 300), veraAdult: adultMark(s.veraAdult),
            veraAdultTitle: str(s.veraAdultTitle, 4000), veraAdultAllowed: s.veraAdultAllowed === true && s.veraAdult === "adult",
        };
        if (blockedFile(title, url, str(s.filename, 400))) return { ok: false, error: blockedMessage };
        const account = s.account === undefined ? this.account : accountId(s.account);
        // (signed out since the first start, the page names its account here first)
        if (this.account === null && account !== null) void this.setAccount(account);
        if (!this.isCurrent(account)) return { ok: false, error: "The account changed. Try again." };
        // two accounts can each have the same film
        const plainId = `${metaId}:${videoId}`.replace(/[^\w:.-]/g, "_");
        const ownId = `${plainId}@${createHash("sha256").update(account ?? "").digest("hex").slice(0, 8)}`;
        const old = this.entries.find((e) => (e.id === plainId || e.id === ownId) && this.owns(e, account));
        const id = old ? old.id : this.entries.some((e) => e.id === plainId) ? ownId : plainId;
        if (old && old.state !== "failed") return { ok: false, id, error: old.state === "done" ? "Already downloaded." : "Already downloading." };
        if (old) this.remove(id, false);
        const headers: Record<string, string> = {};
        if (s.headers && typeof s.headers === "object") {
            for (const [k, v] of Object.entries(s.headers)) {
                if (typeof v === "string" && !/[\r\n\0]/.test(k) && !/[\r\n\0]/.test(v)) headers[k] = v;
            }
        }
        const entry: Entry = {
            id, type: str(s.type, 40) || "movie", metaId, videoId,
            ...title,
            season: Number.isFinite(s.season) ? s.season : null, number: Number.isFinite(s.number) ? s.number : null,
            year: str(s.year, 20), poster: isSafeHttpUrl(str(s.poster)) ? str(s.poster) : "", background: isSafeHttpUrl(str(s.background)) ? str(s.background) : "",
            quality: str(s.quality, 200), provider: str(s.provider, 200), filename: str(s.filename, 400),
            url, headers,
            torrent: t ? {
                infoHash: str(t.infoHash).toLowerCase(),
                fileIdx: Number.isInteger(t.fileIdx) && t.fileIdx >= 0 ? t.fileIdx : null,
                sources: Array.isArray(t.sources) ? t.sources.filter((x: unknown) => typeof x === "string").slice(0, 60) : [],
                server: safeTorrentServer!,
            } : null,
            link: { streamTransportUrl: str(s.link?.streamTransportUrl), metaTransportUrl: str(s.link?.metaTransportUrl) },
            file: "", size: Number(s.size) > 0 ? Number(s.size) : 0, received: 0, state: "queued", error: "",
            subtitles: (Array.isArray(s.subtitles) ? s.subtitles : []).filter((x: any) => x && isSafeHttpUrl(str(x.url))).slice(0, 4).map((x: any) => ({ lang: str(x.lang, 20) || "und", url: str(x.url) })),
            art: {}, addedAt: Date.now(), doneAt: 0, watchedAt: 0,
            account,
        };
        this.entries.push(entry);
        this.changed();
        this.pump();
        this.saveArt(entry).catch(() => { /* art is a nicety */ });
        return { ok: true, id };
    }

    private action(action: string, id: string) {
        const e = this.entries.find((x) => x.id === id && this.owns(x));
        if (action === "openFolder") {
            if (!isSafeLocalPath(this.settings.folder)) return false;
            if (e && e.file && isPathInsideDir(e.file, this.settings.folder) && existsSync(e.file)) {
                shell.showItemInFolder(e.file);
            } else {
                fsp.mkdir(this.settings.folder, { recursive: true }).then(() => shell.openPath(this.settings.folder)).catch(() => { /* nothing to open */ });
            }
            return true;
        }
        if (action === "removeWatched") {
            for (const x of [...this.entries]) if (x.watchedAt && x.state === "done" && this.owns(x)) this.remove(x.id);
            return true;
        }
        if (!e) return false;
        switch (action) {
            case "pause":
                if (e.state === "queued" || e.state === "downloading") {
                    e.state = "paused";
                    this.running.get(id)?.abort();
                }
                break;
            case "resume":
            case "retry":
                if (e.state === "paused" || e.state === "failed") {
                    if (!e.url && !e.torrent) {
                        e.state = "failed";
                        e.error = "Its link isn't kept. Download it again from the title's page.";
                        this.changed();
                        return false;
                    }
                    e.state = "queued";
                    e.error = "";
                }
                break;
            case "remove":
                this.remove(id);
                return true;
            // the player got to the end of it (the page says so)
            case "finished":
                if (!e.watchedAt) e.watchedAt = Date.now();
                this.sweep();
                break;
            case "unwatched":
                e.watchedAt = 0;
                break;
            // (reclassify from an online 18+ check; AdultSafetySpec reclassify — adult never becomes clean)
            case "markAdult":
                if (e.veraAdult === "adult") return true;
                e.veraAdult = "adult";
                break;
            case "markClean":
                if (e.veraAdult !== "legacy") return true;
                e.veraAdult = "clean";
                break;
            default:
                return false;
        }
        this.changed();
        this.pump();
        return true;
    }

    private remove(id: string, announce = true): void {
        const e = this.entries.find((x) => x.id === id);
        if (!e) return;
        this.running.get(id)?.abort();
        const letGo = this.letGo.get(id);
        this.entries = this.entries.filter((x) => x !== e);
        (async () => {
            // (a running download lets go of its files first; it can still name a new one until then)
            await letGo;
            const files = [e.file, ...e.subtitles.map((s) => s.file || ""), e.art.poster || "", e.art.background || ""].filter(Boolean);
            for (const f of files) await fsp.rm(f, { force: true }).catch((err) => logger.warn(`${id}: a file wasn't deleted: ${err}`));
            // the title's own folder goes with its last file (never the downloads folder itself)
            if (e.file && dirname(e.file) !== this.settings.folder) await fsp.rmdir(dirname(e.file)).catch(() => { /* not empty */ });
        })();
        if (announce) this.changed();
    }

    /** Deletes watched downloads the way the settings say */
    private sweep(): void {
        const mode = this.settings.autoDelete;
        if (mode === "off") return;
        const wait = mode === "day" ? 24 * 3600 * 1000 : 0;
        for (const e of [...this.entries]) if (e.state === "done" && e.watchedAt && Date.now() - e.watchedAt >= wait) {
            logger.info(`Deleting watched download ${e.id}`);
            this.remove(e.id);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Downloading

    private pump(): void {
        const busy = this.entries.filter((e) => e.state === "downloading").length;
        let free = Math.max(0, this.settings.parallel - busy);
        for (const e of this.entries) {
            if (free <= 0) break;
            if (e.state !== "queued" || this.running.has(e.id)) continue;
            free--;
            this.letGo.set(e.id, this.run(e));
        }
        const active = this.entries.some((e) => e.state === "downloading" || e.state === "queued");
        // a download keeps the computer from sleeping, the way a film playing does
        if (active && this.blocker < 0) this.blocker = powerSaveBlocker.start("prevent-app-suspension");
        if (!active && this.blocker >= 0) {
            powerSaveBlocker.stop(this.blocker);
            this.blocker = -1;
        }
    }

    private async run(e: Entry): Promise<void> {
        const control = new AbortController();
        this.running.set(e.id, control);
        e.state = "downloading";
        e.error = "";
        this.changed();
        let tries = 0;
        try {
            while (!control.signal.aborted) {
                try {
                    await this.fetchOnce(e, control);
                    break;
                } catch (err: any) {
                    if (control.signal.aborted) break;
                    if (err && err.fatal) throw err;
                    // a dropped connection or a busy server: try again, waiting a little longer each time
                    tries++;
                    if (tries > 6) throw err;
                    logger.warn(`${e.id}: ${err?.message || err}; trying again (${tries})`);
                    e.error = "Connection dropped, trying again…";
                    this.changed();
                    await new Promise<void>((r) => {
                        const timer = setTimeout(r, Math.min(30000, 2000 * 2 ** (tries - 1)));
                        control.signal.addEventListener("abort", () => { clearTimeout(timer); r(); }, { once: true });
                    });
                }
            }
            if (!control.signal.aborted) await this.saveSubtitles(e, control.signal);
            if (!control.signal.aborted) await this.extractEmbedded(e, control.signal);
            if (!control.signal.aborted) {
                e.state = "done";
                e.error = "";
                e.doneAt = Date.now();
                scrubSecrets(e);
                logger.info(`Downloaded ${e.id} (${e.received} bytes)`);
            }
        } catch (err: any) {
            if (!control.signal.aborted) {
                e.state = "failed";
                e.error = err?.message || String(err);
                logger.warn(`${e.id} failed: ${e.error}`);
            }
        } finally {
            this.running.delete(e.id);
            this.letGo.delete(e.id);
            this.speeds.delete(e.id);
            if (e.state === "downloading") e.state = "paused";
            this.changed();
            this.pump();
        }
    }

    /** One go at the file, from where it got to. Throws to retry, or an error marked fatal to stop. */
    private async fetchOnce(e: Entry, control: AbortController): Promise<void> {
        const fatal = (message: string) => Object.assign(new Error(message), { fatal: true });
        if (blockedFile(e, e.url, e.filename)) throw fatal(blockedMessage);
        let url = e.url;
        if (e.torrent) url = await this.torrentUrl(e, control.signal);
        if (e.file && existsSync(e.file)) e.received = (await fsp.stat(e.file)).size;
        else e.received = 0;
        const headers: Record<string, string> = { ...e.headers };
        if (e.received > 0) headers.Range = `bytes=${e.received}-`;

        // no data for a minute: start the request again
        let stall: NodeJS.Timeout | null = null;
        const local = new AbortController();
        const kick = () => {
            if (stall) clearTimeout(stall);
            stall = setTimeout(() => local.abort(), e.torrent ? 180000 : 60000);
        };
        const onAbort = () => local.abort();
        control.signal.addEventListener("abort", onAbort);
        kick();
        try {
            const { response: res, finalUrl } = await safeNetFetch(url, {
                video: e,
                headers,
                signal: local.signal,
                loopbackOnly: Boolean(e.torrent),
                bypassCustomProtocolHandlers: true,
            });
            // A server can name a different file in its response even when every URL was opaque.
            if (blockedFile(e, finalUrl, res.headers.get("content-disposition") || "")) {
                await res.body?.cancel();
                throw fatal(blockedMessage);
            }
            if (res.status === 416 && e.received > 0 && e.size > 0 && e.received >= e.size) return; // already whole
            if (!res.ok) {
                const message = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410
                    ? "The link stopped working (it may have expired). Download it again, or pick another stream."
                    : `The server answered ${res.status}.`;
                if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw fatal(message);
                throw new Error(message);
            }
            // Torrentio's "being downloaded to your debrid" and "limit reached" clips aren't the film
            if (/\/videos\/[a-z_]+_v\d+\.mp4(\?|$)/i.test(finalUrl) || /torrentio\.strem\.fun\/videos\//.test(finalUrl)) {
                throw fatal("Your debrid service doesn't have this one ready yet (it's fetching it). Try again in a few minutes, or pick a stream marked Ready.");
            }
            const length = Number(res.headers.get("content-length")) || 0;
            const partial = res.status === 206;
            const range = partial ? /^bytes (\d+)-\d+\/(\d+|\*)\s*$/i.exec(res.headers.get("content-range") || "") : null;
            // (a part that doesn't say where it starts can't be added to a file)
            const start = range ? Number(range[1]) : partial && e.received > 0 ? -1 : 0;
            if (start !== 0 && start !== e.received) {
                // a part from somewhere else: start over, and ask for the whole file
                await res.body?.cancel();
                if (e.file) await fsp.rm(e.file, { force: true });
                throw new Error("The server sent the wrong part of the file.");
            }
            if (e.received > 0 && start === 0) e.received = 0; // the server can't resume: start over
            const total = partial ? (Number(range?.[2]) || e.received + length) : length;
            if (total > 0) e.size = total;
            if (e.size > 0 && e.size < 20e6 && !e.torrent) throw fatal("That link gave a short clip instead of the video: usually your debrid service doesn't have it ready yet (it's fetching it now). Try again in a few minutes, or pick another stream.");
            if (!e.file) e.file = await this.pathFor(e, res.headers.get("content-type") || "");
            await fsp.mkdir(dirname(e.file), { recursive: true });
            const needed = (e.size || 0) - e.received;
            const free = await this.freeSpace(dirname(e.file));
            if (needed > 0 && free >= 0 && free < needed + 200e6) throw fatal(`Not enough space: it needs ${(needed / 1e9).toFixed(1)} GB and ${(free / 1e9).toFixed(1)} GB is free. Free some up or choose another folder in Downloads → Settings.`);

            const out = await fsp.open(e.file, e.received > 0 ? "a" : "w");
            try {
                if (!res.body) throw new Error("No data came back.");
                const reader = res.body.getReader();
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    kick();
                    await out.write(value);
                    e.received += value.byteLength;
                    this.measure(e);
                    this.changed();
                }
            } finally {
                await out.close();
            }
            if (e.size > 0 && e.received < e.size) throw new Error("The connection closed early.");
            if (e.size <= 0) e.size = e.received;
        } catch (err: any) {
            if (local.signal.aborted && !control.signal.aborted) throw new Error("The download stalled.");
            const disk = diskProblem(err);
            throw disk ? fatal(disk) : err;
        } finally {
            if (stall) clearTimeout(stall);
            control.signal.removeEventListener("abort", onAbort);
        }
    }

    /** A torrent's file from the streaming server, which joins the swarm first */
    private async torrentUrl(e: Entry, signal: AbortSignal): Promise<string> {
        const t = e.torrent!;
        const serverOrigin = normalizeTorrentServer(t.server);
        if (!serverOrigin) {
            throw Object.assign(new Error("Refusing non-loopback streaming server URL."), { fatal: true });
        }
        const sources = t.sources.length ? t.sources : [`dht:${t.infoHash}`];
        let info: any = null;
        try {
            const { response: res } = await safeNetFetch(`${serverOrigin}/${t.infoHash}/create`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ torrent: { infoHash: t.infoHash }, peerSearch: { sources, min: 40, max: 200 }, guessFileIdx: {} }),
                signal,
                loopbackOnly: true,
                maxRedirects: 0,
            });
            info = res.ok ? await res.json().catch(() => null) : null;
        } catch (err: any) {
            if (signal.aborted) throw err;
            throw Object.assign(new Error("Vera's streaming server isn't running, so torrents can't download. Restart Vera, or pick a debrid stream."), { fatal: false });
        }
        if (t.fileIdx === null && info && Array.isArray(info.files) && info.files.length) {
            // (no file named: the largest video in it)
            let best = 0;
            info.files.forEach((f: any, i: number) => { if ((f.length || 0) > (info.files[best].length || 0)) best = i; });
            t.fileIdx = best;
        }
        const selected = info?.files?.[t.fileIdx ?? 0];
        if (selected && blockedFile(e, "", [selected.path, selected.name].flat().join("/"))) {
            throw Object.assign(new Error(blockedMessage), { fatal: true });
        }
        if (!e.filename && selected?.name) e.filename = String(selected.name);
        return `${serverOrigin}/${t.infoHash}/${t.fileIdx ?? 0}`;
    }

    private measure(e: Entry): void {
        const now = Date.now();
        const s = this.speeds.get(e.id);
        if (!s) { this.speeds.set(e.id, { bytes: e.received, at: now, rate: 0 }); return; }
        if (now - s.at < 1000) return;
        const rate = ((e.received - s.bytes) * 1000) / (now - s.at);
        this.speeds.set(e.id, { bytes: e.received, at: now, rate: s.rate ? s.rate * 0.6 + rate * 0.4 : rate });
    }

    /** <folder>/<Title (year)>/<S01E03 - Episode>.mkv, or <folder>/<Title (year)>/<Title (year)>.mkv */
    private async pathFor(e: Entry, contentType: string): Promise<string> {
        let ext = extname(e.filename || "").toLowerCase();
        if (!VIDEO_TYPES[ext]) ext = /mp4/.test(contentType) ? ".mp4" : /webm/.test(contentType) ? ".webm" : ".mkv";
        const show = safeName(e.year && !e.name.includes(e.year) ? `${e.name} (${e.year})` : e.name);
        let base = show;
        if (e.season !== null && e.number !== null) {
            const title = e.episode.replace(/^S\d+ E\d+\s*·?\s*/, "");
            base = safeName(`S${String(e.season).padStart(2, "0")}E${String(e.number).padStart(2, "0")}${title ? ` - ${title}` : ""}`);
        } else if (e.episode) base = safeName(e.episode);
        const dir = join(this.settings.folder, show);
        let file = join(dir, base + ext);
        const taken = (path: string) => existsSync(path) || this.entries.some((x) => x !== e && x.file === path);
        for (let n = 2; taken(file); n++) file = join(dir, `${base} (${n})${ext}`);
        return file;
    }

    /** Subtitles beside the video, the way players find them: Film.en.srt */
    private async saveSubtitles(e: Entry, signal: AbortSignal): Promise<void> {
        const stem = e.file.slice(0, e.file.length - extname(e.file).length);
        const used = new Set<string>();
        for (const s of e.subtitles) {
            if (signal.aborted) return;
            if (s.file && existsSync(s.file)) continue;
            if (!s.url || !isSafeHttpUrl(s.url)) continue;
            try {
                const { response: res } = await safeNetFetch(s.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), bypassCustomProtocolHandlers: true, publicOnly: true });
                if (!res.ok) continue;
                const text = (await readCapped(res, MAX_SUBTITLE_BYTES)).toString("utf8").replace(/^\uFEFF/, "");
                if (!text.trim()) continue;
                const ext = /^﻿?WEBVTT/.test(text) ? ".vtt" : /^\s*\[Script Info\]/i.test(text) ? ".ass" : ".srt";
                let name = `${stem}.${safeName(s.lang).toLowerCase()}`;
                for (let n = 2; used.has(name); n++) name = `${stem}.${safeName(s.lang).toLowerCase()}.${n}`;
                used.add(name);
                await fsp.writeFile(name + ext, text);
                s.file = name + ext;
            } catch (err) {
                // (one that won't load isn't worth failing the video for)
                logger.warn(`${e.id}: a subtitle wasn't saved: ${err}`);
            }
        }
    }

    /**
     * The subtitles inside the video, copied out as files beside it (Film.eng.embedded.srt). The
     * file then plays straight from the disk (a browser can't show subtitles inside a video, so
     * Stremio would otherwise convert the whole film on the fly: slow to skip through), and the
     * subtitles still show in Stremio's menu. Picture subtitles (Blu-ray PGS, DVD) can't be copied
     * out as text and are left in the video.
     */
    private async extractEmbedded(e: Entry, signal: AbortSignal): Promise<void> {
        if (!e.file || !existsSync(e.file)) return;
        const run = async (program: string, args: string[], options: ExecFileOptionsWithStringEncoding) => {
            const work = promisify(execFile)(program, args, options);
            // (execFile's own "signal" option answers before the program has let go of the file)
            const stop = () => { work.child.kill(); };
            signal.addEventListener("abort", stop, { once: true });
            try { return await work; } finally { signal.removeEventListener("abort", stop); }
        };
        try {
            const { stdout } = await run(StreamingServer.getFFprobePath(), ["-v", "error", "-select_streams", "s", "-show_entries", "stream=index,codec_name:stream_tags=language,title", "-of", "json", e.file], { encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 4e6 });
            const tracks: any[] = (JSON.parse(stdout).streams || []).filter((t: any) => /^(subrip|srt|ass|ssa|webvtt|mov_text|text)$/.test(t.codec_name || "")).slice(0, 16);
            const stem = e.file.slice(0, e.file.length - extname(e.file).length);
            const used = new Set(e.subtitles.map((x) => x.file || ""));
            for (const [n, t] of tracks.entries()) {
                if (signal.aborted) return;
                const ass = /^(ass|ssa)$/.test(t.codec_name);
                const lang = safeName(String((t.tags && t.tags.language) || "und")).toLowerCase().slice(0, 12);
                let out = `${stem}.${lang}.embedded${ass ? ".ass" : ".srt"}`;
                for (let k = 2; used.has(out) || existsSync(out); k++) out = `${stem}.${lang}.embedded-${k}${ass ? ".ass" : ".srt"}`;
                try {
                    await run(StreamingServer.getFFmpegPath(), ["-v", "error", "-y", "-i", e.file, "-map", `0:${t.index}`, "-c:s", ass ? "copy" : "srt", out], { encoding: "utf8", windowsHide: true, timeout: 120000 });
                    if (existsSync(out) && statSync(out).size > 0) {
                        used.add(out);
                        e.subtitles.push({ lang, file: out, embedded: true });
                    }
                } catch (err) {
                    logger.warn(`${e.id}: subtitle track ${n} wasn't copied out: ${err}`);
                    await fsp.rm(out, { force: true }).catch(() => { /* nothing was written */ });
                }
            }
            if (signal.aborted) return;
            e.embedded = true;
            if (tracks.length) logger.info(`${e.id}: copied out ${tracks.length} subtitle track(s)`);
            this.changed();
        } catch (err) {
            // (no ffprobe yet: the streaming server's first start fetches it; tried again next launch)
            logger.warn(`${e.id}: couldn't read its subtitle tracks: ${err}`);
        }
    }

    private async saveArt(e: Entry): Promise<void> {
        await fsp.mkdir(this.artDir, { recursive: true });
        for (const kind of ["poster", "background"] as const) {
            const url = e[kind];
            if (!isSafeHttpUrl(url)) continue;
            try {
                const { response: res } = await safeNetFetch(url, { signal: AbortSignal.timeout(20000), bypassCustomProtocolHandlers: true, publicOnly: true });
                if (!res.ok) continue;
                const image = await readCapped(res, MAX_ART_BYTES);
                const file = join(this.artDir, `${e.id.replace(/[^\w.-]/g, "_")}-${kind}.jpg`);
                await fsp.writeFile(file, image);
                if (this.entries.includes(e)) e.art[kind] = file;
                else await fsp.rm(file, { force: true });
            } catch (err) {
                // (the link stays, so it shows while online)
                logger.warn(`${e.id}: its ${kind} wasn't saved: ${err}`);
            }
        }
        this.changed();
    }

    // ---------------------------------------------------------------------------------------------
    // Telling the page, and remembering

    private changed(): void {
        if (!this.saveTimer) this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            fsp.writeFile(this.indexPath, JSON.stringify(this.entries)).catch((err) => logger.warn(`Couldn't save the downloads list: ${err}`));
        }, 1500);
        if (!this.sendTimer) this.sendTimer = setTimeout(() => {
            this.sendTimer = null;
            const w = this.getMainWindow();
            if (w && !w.isDestroyed()) w.webContents.send(IPC_CHANNELS.DL_CHANGED, this.list());
        }, 700);
    }

    /** (links must be gone from the disk now, not after the next pause) */
    private saveNow(): void {
        try {
            writeFileSync(this.indexPath, JSON.stringify(this.entries));
        } catch (err) {
            logger.warn(`Couldn't save the downloads list: ${err}`);
        }
    }

    flush(): void {
        this.saveNow();
    }

    // ---------------------------------------------------------------------------------------------
    // Serving the files to the player (127.0.0.1 only, behind a random path)

    private startServer(): void {
        this.server = createServer((req, res) => this.serve(req, res).catch(() => { try { res.writeHead(500).end(); } catch { /* gone */ } }));
        this.server.listen(0, "127.0.0.1", () => {
            this.port = (this.server!.address() as AddressInfo).port;
            logger.info(`Serving downloads on 127.0.0.1:${this.port}`);
        });
    }

    private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
        res.setHeader("Access-Control-Allow-Origin", "*");
        if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Headers": "range", "Access-Control-Allow-Methods": "GET, HEAD" }).end(); return; }
        const parts = (req.url || "").split("?")[0].split("/").map((p) => { try { return decodeURIComponent(p); } catch { return ""; } });
        // ["", token, id, kind, extra]
        if (parts[1] !== this.token) { res.writeHead(404).end(); return; }
        const e = this.entries.find((x) => x.id === parts[2] && this.owns(x));
        if (!e) { res.writeHead(404).end(); return; }
        let file = "";
        let type = "application/octet-stream";
        if (/^video/.test(parts[3] || "") && e.state === "done") {
            file = e.file;
            type = VIDEO_TYPES[extname(e.file).toLowerCase()] || "video/x-matroska";
        } else if (parts[3] === "sub") {
            file = e.subtitles[Number(parts[4])]?.file || "";
            type = file.endsWith(".vtt") ? "text/vtt; charset=utf-8" : "text/plain; charset=utf-8";
        } else if (parts[3] === "art") {
            file = (parts[4] === "poster" ? e.art.poster : e.art.background) || "";
            type = "image/jpeg";
        }
        if (!file || !existsSync(file)) { res.writeHead(404).end(); return; }
        const size = (await fsp.stat(file)).size;
        const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
        const headers: Record<string, string | number> = { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Disposition": `inline; filename="${encodeURIComponent(basename(file))}"` };
        if (range && (range[1] || range[2])) {
            let start = range[1] ? Number(range[1]) : size - Number(range[2]);
            let end = range[1] && range[2] ? Number(range[2]) : size - 1;
            start = Math.max(0, start);
            end = Math.min(size - 1, end);
            if (start > end || start >= size) { res.writeHead(416, { "Content-Range": `bytes */${size}` }).end(); return; }
            res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
            if (req.method === "HEAD") { res.end(); return; }
            createReadStream(file, { start, end }).pipe(res);
        } else {
            res.writeHead(200, { ...headers, "Content-Length": size });
            if (req.method === "HEAD") { res.end(); return; }
            createReadStream(file).pipe(res);
        }
    }
}

const Downloads = new DownloadsImpl();
export default Downloads;
