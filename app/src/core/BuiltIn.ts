import { app } from "electron";
import { closeSync, cpSync, existsSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import Properties from "./Properties";
import Helpers from "../utils/Helpers";
import ExtractMetaData from "../utils/ExtractMetaData";
import { getLogger } from "../utils/logger";

const logger = getLogger("BuiltIn");

export const BUILT_IN_PLUGIN = "dxbi.plugin.js";

function readHeader(filePath: string, bytes = 2048): string {
    const fd = openSync(filePath, "r");
    try {
        const buf = Buffer.allocUnsafe(bytes);
        const n = readSync(fd, buf, 0, bytes, 0);
        return buf.subarray(0, n).toString("utf8");
    } finally {
        closeSync(fd);
    }
}

/** Removes the retired legacy branding plugin from installed profiles on upgrade. */
export function cleanupLegacyVeraPlugin(): void {
    const installed = join(Properties.pluginsPath, "0-vera.plugin.js");
    try {
        if (existsSync(installed)) {
            unlinkSync(installed);
            logger.info("Removed retired legacy branding plugin 0-vera.plugin.js.");
        }
    } catch (err) {
        logger.error("Failed to remove legacy branding plugin: " + (err as Error).message);
    }
}

/**
 * dx.bi ships inside the app. It's kept in the plugins folder like any other plugin, so the
 * plugin's own update check keeps working between app releases: the bundled copy only replaces
 * an older one.
 */
export function seedBuiltInPlugin(): void {
    // packaged: <app>/static; running from the source tree: the app path is dist/, one level down
    const bundled = [join(app.getAppPath(), "static", BUILT_IN_PLUGIN), join(app.getAppPath(), "..", "static", BUILT_IN_PLUGIN)]
        .find((p) => existsSync(p)) || join(app.getAppPath(), "static", BUILT_IN_PLUGIN);
    const installed = join(Properties.pluginsPath, BUILT_IN_PLUGIN);
    const stampPath = join(Properties.pluginsPath, ".dxbi-plugin.stamp");
    try {
        const appVersion = app.getVersion();
        const bundledStat = statSync(bundled);
        const bundledVersion = ExtractMetaData.extractMetadataFromText(readHeader(bundled))?.version;
        const installedStat = existsSync(installed) ? statSync(installed) : null;
        if (installedStat) {
            try {
                const stamp = JSON.parse(readFileSync(stampPath, "utf8"));
                if (
                    stamp.size === bundledStat.size &&
                    stamp.mtimeMs === bundledStat.mtimeMs &&
                    stamp.version === bundledVersion &&
                    stamp.appVersion === appVersion &&
                    stamp.installedSize === installedStat.size &&
                    stamp.installedMtimeMs === installedStat.mtimeMs &&
                    ExtractMetaData.extractMetadataFromText(readHeader(installed))?.version === bundledVersion
                ) {
                    return;
                }
            } catch { /* missing or invalid stamp; verify full contents */ }
        }
        const content = readFileSync(bundled, "utf-8");
        const sameContent = !!installedStat && installedStat.size === bundledStat.size && readFileSync(installed, "utf-8") === content;
        if (!sameContent) {
            writeFileSync(installed, content, "utf-8");
            logger.info(`Installed the built-in Vera plugin v${bundledVersion}.`);
        }
        const finalStat = sameContent ? installedStat! : statSync(installed);
        writeFileSync(stampPath, JSON.stringify({
            size: bundledStat.size,
            mtimeMs: bundledStat.mtimeMs,
            version: bundledVersion,
            appVersion,
            installedSize: finalStat.size,
            installedMtimeMs: finalStat.mtimeMs,
        }));
    } catch (err) {
        logger.error("Failed to install the built-in Vera plugin: " + (err as Error).message);
    }
}

// What comes over from Stremio Enhanced: the Stremio sign-in, library and app settings (browser
// storage), plugins and themes with their settings, and the streaming server it downloaded
// (not window transparency: Vera's look isn't made for a see-through window)
const IMPORT_ITEMS = ["Local Storage", "IndexedDB", "Session Storage", "plugins", "themes", "streamingserver",
    "use_stremio_service_for_streaming", "use_server_js_for_streaming"];

/**
 * First launch only: offer to bring everything over from Stremio Enhanced, so Vera opens signed
 * in and set up exactly as before.
 */
export async function offerEnhancedImport(): Promise<void> {
    const from = Properties.enhancedImportPath;
    const to = Properties.enhancedPath;
    const marker = join(to, ".import-offered");
    if (existsSync(marker) || existsSync(join(to, "Local Storage")) || !existsSync(join(from, "Local Storage"))) return;
    writeFileSync(marker, new Date().toISOString());

    // (DXBI_IMPORT=copy|fresh answers for automated tests)
    const preset = process.env.DXBI_IMPORT;
    const choice = preset ? (preset === "copy" ? 0 : 1) : await Helpers.showAlert(
        "question",
        "Bring your Stremio Enhanced setup?",
        "Vera found Stremio Enhanced on this computer. It can copy your Stremio sign-in, library, settings, " +
        "plugins and themes over, so everything is just as you left it.\n\n" +
        "Close Stremio Enhanced first if it's open. Stremio Enhanced itself isn't changed.",
        ["Copy my setup", "Start fresh"]
    );
    if (choice !== 0) return;

    for (const item of IMPORT_ITEMS) {
        const src = join(from, item);
        if (!existsSync(src)) continue;
        try {
            cpSync(src, join(to, item), { recursive: true, force: true, errorOnExist: false });
            logger.info(`Imported ${item} from Stremio Enhanced.`);
        } catch (err) {
            logger.warn(`Couldn't import ${item}: ${(err as Error).message}`);
        }
    }
}
