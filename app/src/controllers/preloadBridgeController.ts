import { type BrowserWindow, ipcMain } from "electron";
import { readFileSync } from "fs";
import { join } from "path";
import { IPC_CHANNELS } from "../constants";
import ModManager from "../core/ModManager";
import Properties from "../core/Properties";
import Updater from "../core/Updater";
import { assertTrustedIpcSender, isTrustedIpcSender, type IpcEventLike } from "../utils/IpcSender";
import { openOutside } from "../utils/SafeLinks";
import { sanitizeHttpsUrl } from "../utils/WebSecurity";
import { getLogger } from "../utils/logger";

const logger = getLogger("PreloadBridge");

let desktopBridgeCache: string | null = null;

function readDesktopBridge(): string {
    if (desktopBridgeCache !== null) return desktopBridgeCache;
    desktopBridgeCache = readFileSync(join(__dirname, "..", "..", "static", "dxbi-desktop.js"), "utf8");
    return desktopBridgeCache;
}

export interface PreloadBridgeOptions {
    getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
    getMiniWindow?: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
    appOrigin?: string;
}

export function setupPreloadBridge(options: PreloadBridgeOptions): void {
    const checkSender = (event: IpcEventLike, allowMini = false, channel?: string): void => {
        assertTrustedIpcSender(event, { ...options, allowMini }, channel);
    };

    // Document-start desktop bridge script (sync IPC so it executes before Stremio's scripts).
    // Fails loudly on read errors (never returns an empty string fallback), while always
    // populating event.returnValue before throwing so Electron sync IPC never deadlocks.
    ipcMain.on(IPC_CHANNELS.PRELOAD_DESKTOP_BRIDGE, (event) => {
        if (!isTrustedIpcSender(event, { ...options, allowMini: true })) {
            const msg = `Untrusted IPC sender on ${IPC_CHANNELS.PRELOAD_DESKTOP_BRIDGE}.`;
            logger.warn(msg);
            event.returnValue = { error: msg };
            return;
        }
        try {
            event.returnValue = readDesktopBridge();
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            logger.error(`Failed to read dxbi-desktop.js: ${message}`);
            event.returnValue = { error: message };
            throw err;
        }
    });

    // Mod / theme filesystem operations (contained inside Properties.{plugins,themes}Path by ModManager)
    ipcMain.handle(IPC_CHANNELS.MOD_LIST_PLUGINS, (event) => {
        checkSender(event, true, IPC_CHANNELS.MOD_LIST_PLUGINS);
        return ModManager.listInstalledModsWithMeta("plugin");
    });
    ipcMain.handle(IPC_CHANNELS.MOD_LIST_THEMES, (event) => {
        checkSender(event, true, IPC_CHANNELS.MOD_LIST_THEMES);
        return ModManager.listInstalledModsWithMeta("theme");
    });
    ipcMain.handle(IPC_CHANNELS.MOD_GET_PLUGIN_CONTENT, (event, fileName: unknown) => {
        checkSender(event, true, IPC_CHANNELS.MOD_GET_PLUGIN_CONTENT);
        if (typeof fileName !== "string") return null;
        return ModManager.getPluginContent(fileName);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_GET_THEME_CONTENT, (event, fileName: unknown) => {
        checkSender(event, true, IPC_CHANNELS.MOD_GET_THEME_CONTENT);
        if (typeof fileName !== "string") return null;
        return ModManager.getThemeContent(fileName);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_OPEN_FOLDER, (event, which: unknown) => {
        checkSender(event, false, IPC_CHANNELS.MOD_OPEN_FOLDER);
        if (which === "themes") ModManager.openFolder(Properties.themesPath);
        else if (which === "plugins") ModManager.openFolder(Properties.pluginsPath);
        else logger.warn(`Refusing unexpected folder kind: ${String(which)}`);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_DELETE, (event, fileName: unknown, type: unknown) => {
        checkSender(event, false, IPC_CHANNELS.MOD_DELETE);
        if (typeof fileName !== "string" || (type !== "plugin" && type !== "theme")) return;
        ModManager.deleteModFile(fileName, type);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_SAVE, (event, fileName: unknown, type: unknown, content: unknown) => {
        checkSender(event, false, IPC_CHANNELS.MOD_SAVE);
        if (typeof fileName !== "string" || (type !== "plugin" && type !== "theme") || typeof content !== "string") {
            throw new Error("Invalid mod save arguments.");
        }
        ModManager.saveModFile(fileName, type, content);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_FETCH_REGISTRY, (event) => {
        checkSender(event, false, IPC_CHANNELS.MOD_FETCH_REGISTRY);
        return ModManager.fetchMods();
    });
    ipcMain.handle(IPC_CHANNELS.MOD_DOWNLOAD, (event, modLink: unknown, type: unknown) => {
        checkSender(event, false, IPC_CHANNELS.MOD_DOWNLOAD);
        if (typeof modLink !== "string" || (type !== "plugin" && type !== "theme")) {
            throw new Error("Invalid mod download arguments.");
        }
        return ModManager.downloadMod(modLink, type);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_CHECK_UPDATE, (event, itemFile: unknown) => {
        checkSender(event, false, IPC_CHANNELS.MOD_CHECK_UPDATE);
        if (typeof itemFile !== "string") return null;
        return ModManager.checkUpdateData(itemFile);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_OPEN_EXTERNAL, (event, url: unknown) => {
        checkSender(event, false, IPC_CHANNELS.MOD_OPEN_EXTERNAL);
        const safe = sanitizeHttpsUrl(url);
        if (safe) openOutside(safe);
    });

    // Updater version + main-resolved verified download-and-open.
    // The renderer never chooses asset URLs, versions, or shell paths.
    ipcMain.on(IPC_CHANNELS.UPDATE_GET_VERSION, (event) => {
        if (!isTrustedIpcSender(event, { ...options, allowMini: false })) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.UPDATE_GET_VERSION}.`);
            event.returnValue = null;
            return;
        }
        event.returnValue = Updater.getCurrentVersion();
    });
    ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD_AND_OPEN, async (event) => {
        checkSender(event, false, IPC_CHANNELS.UPDATE_DOWNLOAD_AND_OPEN);
        return await Updater.downloadAndOpenLatestUpdateMain();
    });
}
