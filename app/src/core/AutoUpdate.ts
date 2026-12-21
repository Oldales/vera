import { app, dialog, ipcMain, type BrowserWindow } from "electron";
import { autoUpdater } from "electron-updater";
import { existsSync as veraExists, readFileSync as veraRead, writeFileSync as veraWrite } from "fs";
import { join as veraJoin } from "path";
import { IPC_CHANNELS } from "../constants";
import { assertTrustedIpcSender, isTrustedIpcSender } from "../utils/IpcSender";
import { getLogger } from "../utils/logger";

// The whole app updates itself: a new release downloads in the background and installs when dx.bi
// restarts. Works for the Windows installer and the Linux AppImage. macOS (apps must be signed by
// Apple's developer programme to replace themselves) and the Windows portable .exe keep the
// "Update available → Download" popup (core/Updater.ts).

const logger = getLogger("AutoUpdate");

const AUTH_STATUS_RE = /\b(?:HttpError:\s*|HTTP\s+(?:error\s+)?|status(?:\s*code)?[\s:=]+)(401|403)\b/i;
const AUTH_TEXT_RE = /\b(?:401\s+Unauthorized|403\s+Forbidden|Bad credentials)\b/i;

function isAuthStatus(value: unknown): boolean {
    return value === 401 || value === 403 || value === "401" || value === "403";
}

/**
 * Inspects an electron-updater error (including wrapped/nested cause, error, response,
 * message, and stack fields) for HTTP 401/403 authentication failures.
 */
export function isAuthFailureError(err: unknown, extraMessage?: string): boolean {
    const seen = new Set<unknown>();
    const queue: unknown[] = [];
    if (err !== undefined && err !== null) queue.push(err);
    if (typeof extraMessage === "string" && extraMessage) queue.push(extraMessage);

    while (queue.length > 0) {
        const current = queue.shift();
        if (current === undefined || current === null) continue;
        if (typeof current === "string") {
            if (AUTH_STATUS_RE.test(current) || AUTH_TEXT_RE.test(current)) return true;
            continue;
        }
        if (typeof current !== "object") continue;
        if (seen.has(current)) continue;
        seen.add(current);

        const obj = current as Record<string, unknown>;
        if (isAuthStatus(obj.statusCode) || isAuthStatus(obj.status)) return true;
        if (typeof obj.message === "string" && (AUTH_STATUS_RE.test(obj.message) || AUTH_TEXT_RE.test(obj.message))) return true;
        if (typeof obj.stack === "string" && (AUTH_STATUS_RE.test(obj.stack) || AUTH_TEXT_RE.test(obj.stack))) return true;
        if (typeof obj.description === "string" && (AUTH_STATUS_RE.test(obj.description) || AUTH_TEXT_RE.test(obj.description))) return true;

        for (const nestedKey of ["cause", "error", "originalError", "innerError", "response"]) {
            if (obj[nestedKey] !== undefined && obj[nestedKey] !== null) queue.push(obj[nestedKey]);
        }
        if (Array.isArray(obj.errors)) {
            for (const item of obj.errors) queue.push(item);
        }
    }
    return false;
}

export function canAutoUpdate(): boolean {
    if (!app.isPackaged) return false;
    if (process.platform === "win32") return !process.env.PORTABLE_EXECUTABLE_DIR;
    if (process.platform === "linux") return !!process.env.APPIMAGE;
    return false;
}

export function setupAutoUpdate(window: () => BrowserWindow | null): void {
    const senderOpts = { getMainWindow: window, allowMini: false };
    ipcMain.on(IPC_CHANNELS.AUTO_UPDATE_AVAILABLE, (event) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.AUTO_UPDATE_AVAILABLE}.`);
            event.returnValue = false;
            return;
        }
        event.returnValue = canAutoUpdate();
    });
    ipcMain.handle(IPC_CHANNELS.AUTO_UPDATE_AVAILABLE, (event) => {
        assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.AUTO_UPDATE_AVAILABLE);
        return canAutoUpdate();
    });
    if (!canAutoUpdate()) return;

    autoUpdater.logger = { info: (m: unknown) => logger.info(String(m)), warn: (m: unknown) => logger.warn(String(m)), error: (m: unknown) => logger.error(String(m)), debug: () => {} };
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    // Vera: updates come from the public GitHub repository (if a legacy local token file exists,
    // use it and fall back automatically to public on 401/403).
    try {
        const tokenFile = veraJoin(app.getPath("userData"), "vera-update-token");
        const token = veraExists(tokenFile) ? veraRead(tokenFile, "utf8").trim() : "";
        if (token) autoUpdater.setFeedURL({ provider: "github", owner: "Oldales", repo: "vera", private: true, token });
        else autoUpdater.setFeedURL({ provider: "github", owner: "Oldales", repo: "vera", private: false });
    } catch (err) {
        logger.error("Vera update token: " + (err as Error).message);
    }
    // Vera: download each update once, whole. The "only the changed parts" download can't work from a
    // private repository: GitHub answers its request for the small map file with the full installer,
    // so it fetched the installer three times before falling back to a normal download.
    autoUpdater.disableDifferentialDownload = true;
    // Vera: look for updates by itself at most once a week. The time of the last check that worked is
    // kept in %APPDATA%\dxbi\vera-update-last-check; a failed check is tried again at the next start.
    // "Check for updates" in Settings always checks.
    const veraLastCheckFile = veraJoin(app.getPath("userData"), "vera-update-last-check");
    const veraWeek = 7 * 24 * 60 * 60 * 1000;
    const veraCheckDue = (): boolean => {
        let last: number;
        try { last = Number(veraRead(veraLastCheckFile, "utf8").trim()); } catch { return true; }
        const age = Date.now() - last;
        return !Number.isFinite(age) || age < 0 || age >= veraWeek;
    };
    const veraCheckDone = (): void => {
        try { veraWrite(veraLastCheckFile, String(Date.now())); } catch (err) { logger.error("Vera update check time: " + (err as Error).message); }
    };
    autoUpdater.on("update-not-available", veraCheckDone);
    autoUpdater.on("update-downloaded", veraCheckDone);

    let askedByViewer = false;
    let offered: string | null = null;
    let fellBackToPublic = false;

    autoUpdater.on("update-available", (info) => {
        if (askedByViewer) {
            dialog.showMessageBox({ type: "info", title: "Update found", message: `Downloading Vera ${info.version} in the background. It'll ask to restart when it's ready.`, buttons: ["OK"] });
        }
    });
    autoUpdater.on("update-not-available", () => {
        if (askedByViewer) dialog.showMessageBox({ type: "info", title: "No update available", message: `You're running the latest version (v${app.getVersion()}).`, buttons: ["OK"] });
        askedByViewer = false;
    });
    autoUpdater.on("error", (err: Error, message?: string) => {
        if (!fellBackToPublic && isAuthFailureError(err, message)) {
            fellBackToPublic = true;
            logger.warn("Private update check failed with auth error; switching to public GitHub feed and retrying.");
            try {
                autoUpdater.setFeedURL({ provider: "github", owner: "Oldales", repo: "vera", private: false });
                queueMicrotask(() => {
                    void autoUpdater.checkForUpdates().catch((retryErr) => logger.error(`Update check failed: ${retryErr?.message || retryErr}`));
                });
                return;
            } catch (feedErr) {
                logger.error(`Public feed fallback failed: ${(feedErr as Error)?.message || feedErr}`);
            }
        }
        logger.error(`Update failed: ${err?.message || err}`);
        const contents = window()?.webContents;
        if (contents) void contents.executeJavaScript("try { const k = 'vera.problemPending', s = JSON.parse(localStorage.getItem('dxbi.settings') || 'null') || {}, u = (JSON.parse(localStorage.getItem('profile') || 'null') || {}).auth?.user; if (s.veraProblemLog === true && u?._id) { const l = JSON.parse(localStorage.getItem(k) || '[]'); l.push({ kind: 'update', code: 'failed', at: Date.now(), account: u.parent_id || u._id }); localStorage.setItem(k, JSON.stringify(l.slice(-20))); void window.veraLog?.flush?.(); } } catch (_) {}").catch(() => {});
        if (askedByViewer) dialog.showMessageBox({ type: "error", title: "Update check failed", message: "Couldn't check for updates right now. Please try again later.", buttons: ["OK"] });
        askedByViewer = false;
    });
    autoUpdater.on("update-downloaded", async (info) => {
        askedByViewer = false;
        if (offered === info.version) return;
        offered = info.version;
        const win = window();
        const options = {
            type: "info" as const,
            title: "Time to update, honey",
            message: `${app.getVersion()} → ${info.version}`,
            detail: "Restart now to update, or it'll install the next time you close Vera.",
            buttons: ["Restart now", "Later"],
            defaultId: 0,
            cancelId: 1,
        };
        const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
        if (response === 0) autoUpdater.quitAndInstall(true, true);
    });

    ipcMain.on(IPC_CHANNELS.AUTO_UPDATE_CHECK, (event, viewerAsked: boolean) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.AUTO_UPDATE_CHECK}.`);
            return;
        }
        if (!viewerAsked && !veraCheckDue()) {
            logger.info("Vera looked for updates less than a week ago; not checking now.");
            return;
        }
        askedByViewer = !!viewerAsked;
        autoUpdater.checkForUpdates().catch((err) => {
            if (!fellBackToPublic || !isAuthFailureError(err)) {
                logger.error(`Update check failed: ${err?.message || err}`);
            }
        });
    });
}
