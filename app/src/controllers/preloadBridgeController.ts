import { ipcMain, shell } from "electron";
import { readFileSync } from "fs";
import { join } from "path";
import { IPC_CHANNELS } from "../constants";
import ModManager from "../core/ModManager";
import Properties from "../core/Properties";
import Updater from "../core/Updater";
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

export function setupPreloadBridge(): void {
    // Document-start desktop bridge script (sync IPC so it executes before Stremio's scripts)
    ipcMain.on(IPC_CHANNELS.PRELOAD_DESKTOP_BRIDGE, (event) => {
        try {
            event.returnValue = readDesktopBridge();
        } catch (err) {
            logger.error(`Failed to read dxbi-desktop.js: ${(err as Error).message}`);
            event.returnValue = "";
        }
    });

    // Mod / theme filesystem operations (contained inside Properties.{plugins,themes}Path by ModManager)
    ipcMain.handle(IPC_CHANNELS.MOD_LIST_PLUGINS, () => ModManager.listInstalledPluginsWithMeta());
    ipcMain.handle(IPC_CHANNELS.MOD_LIST_THEMES, () => ModManager.listInstalledThemesWithMeta());
    ipcMain.handle(IPC_CHANNELS.MOD_GET_PLUGIN_CONTENT, (_, fileName: unknown) => {
        if (typeof fileName !== "string") return null;
        return ModManager.getPluginContent(fileName);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_GET_THEME_CONTENT, (_, fileName: unknown) => {
        if (typeof fileName !== "string") return null;
        return ModManager.getThemeContent(fileName);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_OPEN_FOLDER, (_, which: unknown) => {
        if (which === "themes") ModManager.openFolder(Properties.themesPath);
        else if (which === "plugins") ModManager.openFolder(Properties.pluginsPath);
        else logger.warn(`Refusing unexpected folder kind: ${String(which)}`);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_DELETE, (_, fileName: unknown, type: unknown) => {
        if (typeof fileName !== "string" || (type !== "plugin" && type !== "theme")) return;
        ModManager.deleteModFile(fileName, type);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_SAVE, (_, fileName: unknown, type: unknown, content: unknown) => {
        if (typeof fileName !== "string" || (type !== "plugin" && type !== "theme") || typeof content !== "string") {
            throw new Error("Invalid mod save arguments.");
        }
        ModManager.saveModFile(fileName, type, content);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_FETCH_REGISTRY, () => ModManager.fetchMods());
    ipcMain.handle(IPC_CHANNELS.MOD_DOWNLOAD, (_, modLink: unknown, type: unknown) => {
        if (typeof modLink !== "string" || (type !== "plugin" && type !== "theme")) {
            throw new Error("Invalid mod download arguments.");
        }
        return ModManager.downloadMod(modLink, type);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_CHECK_UPDATE, (_, itemFile: unknown) => {
        if (typeof itemFile !== "string") return null;
        return ModManager.checkUpdateData(itemFile);
    });
    ipcMain.handle(IPC_CHANNELS.MOD_OPEN_EXTERNAL, (_, url: unknown) => {
        const safe = sanitizeHttpsUrl(url);
        if (safe) openOutside(safe);
    });

    // Updater version + verified download-and-open (renderer never supplies a shell path)
    ipcMain.on(IPC_CHANNELS.UPDATE_GET_VERSION, (event) => {
        event.returnValue = Updater.getCurrentVersion();
    });
    ipcMain.handle(IPC_CHANNELS.UPDATE_DOWNLOAD_AND_OPEN, async (_, assetUrl: unknown, assetName: unknown, checksumAssetUrl?: unknown) => {
        if (typeof assetUrl !== "string" || typeof assetName !== "string") {
            throw new Error("Invalid update download arguments.");
        }
        const filePath = await Updater.downloadVerifiedReleaseAssetMain(
            assetUrl,
            assetName,
            typeof checksumAssetUrl === "string" ? checksumAssetUrl : undefined,
        );
        const isSetupOrMac = assetName.includes("Setup") || assetName.endsWith(".dmg");
        if (isSetupOrMac) {
            await shell.openPath(filePath);
        } else {
            shell.showItemInFolder(filePath);
        }
        return filePath;
    });
}
