import { readFileSync, writeFileSync, readdirSync, renameSync, statSync, existsSync, mkdirSync, unlinkSync } from "fs";
import { randomBytes } from "crypto";
import { shell } from "electron";
import { basename, join, resolve } from "path";
import Properties from "./Properties";
import { MetaData } from "../interfaces/MetaData";
import { getLogger } from "../utils/logger";
import { FILE_EXTENSIONS, URLS } from "../constants";
import ExtractMetaData from "../utils/ExtractMetaData";
import { extractMetadataFromFile } from "../utils/ExtractMetaDataFile";
import RegistryMetaData from "../interfaces/RegistryMetaData";
import Helpers from "../utils/Helpers";
import { resolveContainedPath, sanitizeHttpsUrl } from "../utils/Security";

function hasExpectedModExtension(fileName: string, type: "plugin" | "theme"): boolean {
    const ext = type === "plugin" ? FILE_EXTENSIONS.PLUGIN : FILE_EXTENSIONS.THEME;
    return fileName.endsWith(ext) && fileName.length > ext.length;
}

class ModManager {
    private static logger = getLogger("ModManager");

    public static getPluginContent(pluginName: string): string | null {
        if (!hasExpectedModExtension(pluginName, "plugin")) return null;
        const pluginPath = resolveContainedPath(Properties.pluginsPath, pluginName);
        if (!pluginPath || !existsSync(pluginPath)) return null;
        return readFileSync(pluginPath, "utf-8");
    }

    public static getThemeContent(themeName: string): { css: string; meta: MetaData | null } | null {
        if (!hasExpectedModExtension(themeName, "theme")) return null;
        const themePath = resolveContainedPath(Properties.themesPath, themeName);
        if (!themePath || !existsSync(themePath)) return null;
        const css = readFileSync(themePath, "utf-8");
        const meta = ExtractMetaData.extractMetadataFromText(css);
        return { css, meta };
    }

    public static listInstalledModsWithMeta(type: "plugin" | "theme"): Array<{ fileName: string; meta: MetaData | null }> {
        const dirPath = type === "plugin" ? Properties.pluginsPath : Properties.themesPath;
        if (!existsSync(dirPath)) return [];
        const entries: Array<{ fileName: string; meta: MetaData | null }> = [];
        for (const fileName of readdirSync(dirPath)) {
            if (!hasExpectedModExtension(fileName, type)) continue;
            const fullPath = resolveContainedPath(dirPath, fileName);
            if (!fullPath) continue;
            try {
                if (!statSync(fullPath).isFile()) continue;
            } catch {
                continue;
            }
            entries.push({
                fileName,
                meta: extractMetadataFromFile(fullPath),
            });
        }
        return entries;
    }

    public static openFolder(folderPath: string): void {
        const resolved = resolve(String(folderPath || ""));
        const allowed = [resolve(Properties.themesPath), resolve(Properties.pluginsPath)];
        if (!allowed.includes(resolved)) {
            this.logger.warn(`Refusing to open unexpected folder: ${folderPath}`);
            return;
        }
        shell.openPath(resolved).then(error => {
            if (error) this.logger.error(`Failed to open folder ${resolved}: ${error}`);
        });
    }

    /** The links the registry listed when it was last fetched. Nothing else is downloaded: the page could ask for any link. */
    private static listed: Record<"plugin" | "theme", Set<string>> | null = null;

    public static async fetchMods(): Promise<{ plugins: unknown[]; themes: unknown[] }> {
        const response = await fetch(URLS.REGISTRY);
        const mods = await response.json();
        const links = (list: unknown): Set<string> => new Set((Array.isArray(list) ? list : [])
            .map((mod) => sanitizeHttpsUrl(mod?.download))
            .filter((link): link is string => !!link));
        this.listed = { plugin: links(mods?.plugins), theme: links(mods?.themes) };
        return mods;
    }

    public static async downloadMod(modLink: string, type: "plugin" | "theme"): Promise<string> {
        const safeUrl = sanitizeHttpsUrl(modLink);
        if (!safeUrl) {
            throw new Error(`Refusing to download ${type} from non-HTTPS URL.`);
        }
        const saveDir = type === "plugin" ? Properties.pluginsPath : Properties.themesPath;
        const rawFilename = basename(new URL(safeUrl).pathname);
        if (!hasExpectedModExtension(rawFilename, type)) {
            const ext = type === "plugin" ? FILE_EXTENSIONS.PLUGIN : FILE_EXTENSIONS.THEME;
            throw new Error(`Refusing to save ${type} with invalid extension (expected ${ext}): ${rawFilename}`);
        }
        // (the list the page shows can be from before Vera restarted)
        if (!this.listed) await this.fetchMods();
        if (!this.listed?.[type].has(safeUrl)) {
            throw new Error(`Refusing to download a ${type} the registry doesn't list.`);
        }
        if (!existsSync(saveDir)) mkdirSync(saveDir, { recursive: true });
        const filePath = resolveContainedPath(saveDir, rawFilename);
        if (!filePath) {
            throw new Error(`Refusing to save ${type} with unsafe filename: ${rawFilename}`);
        }

        this.logger.info(`Downloading ${type} from: ${safeUrl}`);
        const response = await fetch(safeUrl);
        if (!response.ok) throw new Error(`Failed to download: ${response.status}`);

        const buffer = Buffer.from(await response.arrayBuffer());
        // Write via exclusive-create temp file (wx refuses following an existing symlink), then
        // recheck containment and atomically rename onto the final path. On POSIX this eliminates
        // the symlink-following write TOCTOU; on Windows NTFS a narrow same-user race remains
        // between containment verification and replace-rename over a reparse point.
        // Fixed-length name ending in .tmp: a leftover after a crash never looks like an installed mod.
        const tmpName = `.vera-download-${randomBytes(8).toString("hex")}.tmp`;
        const tmpPath = join(saveDir, tmpName);
        try {
            writeFileSync(tmpPath, buffer, { flag: "wx", mode: 0o600 });
            const finalPath = resolveContainedPath(saveDir, rawFilename);
            if (!finalPath) {
                throw new Error(`Refusing to save ${type} with unsafe filename: ${rawFilename}`);
            }
            renameSync(tmpPath, finalPath);
            this.logger.info(`Downloaded ${type} saved to: ${finalPath}`);
            return finalPath;
        } catch (err) {
            try { unlinkSync(tmpPath); } catch { /* ignore */ }
            throw err;
        }
    }

    public static deleteModFile(fileName: string, type: "plugin" | "theme"): void {
        if (!hasExpectedModExtension(fileName, type)) {
            this.logger.warn(`Refusing to delete ${type} with invalid extension: ${fileName}`);
            return;
        }
        const baseDir = type === "plugin" ? Properties.pluginsPath : Properties.themesPath;
        const targetPath = resolveContainedPath(baseDir, fileName);
        if (!targetPath) {
            this.logger.warn(`Refusing to delete ${type} with unsafe filename: ${fileName}`);
            return;
        }
        if (existsSync(targetPath)) {
            unlinkSync(targetPath);
            this.logger.info(`Deleted ${type} file: ${fileName}`);
        }
    }

    public static saveModFile(fileName: string, type: "plugin" | "theme", content: string): void {
        const baseDir = type === "plugin" ? Properties.pluginsPath : Properties.themesPath;
        const targetPath = resolveContainedPath(baseDir, fileName);
        if (!targetPath) {
            throw new Error(`Refusing to save ${type} with unsafe filename: ${fileName}`);
        }
        if (!hasExpectedModExtension(fileName, type)) {
            const ext = type === "plugin" ? FILE_EXTENSIONS.PLUGIN : FILE_EXTENSIONS.THEME;
            throw new Error(`Refusing to save ${type} with invalid extension (expected ${ext}): ${fileName}`);
        }
        writeFileSync(targetPath, content, 'utf-8');
    }

    public static async checkUpdateData(itemFile: string): Promise<{
        hasUpdate: boolean;
        newContent?: string;
        newMetaData?: MetaData;
        installedMetaData?: MetaData;
        registryVersion?: string | null;
        updateUrl?: string;
    } | null> {
        const type = itemFile.endsWith(FILE_EXTENSIONS.THEME) ? "theme" : "plugin";
        if (!hasExpectedModExtension(itemFile, type)) {
            this.logger.warn(`Refusing to check updates for invalid mod extension: ${itemFile}`);
            return null;
        }
        const baseDir = type === "theme" ? Properties.themesPath : Properties.pluginsPath;
        const itemPath = resolveContainedPath(baseDir, itemFile);
        if (!itemPath) {
            this.logger.warn(`Refusing to check updates for unsafe filename: ${itemFile}`);
            return null;
        }
        
        const installedMetaData = extractMetadataFromFile(itemPath) as MetaData | null;
        if (!installedMetaData?.updateUrl || installedMetaData.updateUrl === "none") return null;

        const safeUpdateUrl = sanitizeHttpsUrl(installedMetaData.updateUrl);
        if (!safeUpdateUrl) {
            this.logger.warn(`Refusing non-HTTPS updateUrl for ${itemFile}: ${installedMetaData.updateUrl}`);
            return null;
        }

        try {
            const request = await fetch(safeUpdateUrl);
            if (request.status !== 200) return null;

            const responseText = await request.text();
            const extractedMetaData = ExtractMetaData.extractMetadataFromText(responseText) as MetaData | null;
            
            if (!extractedMetaData) {
                this.logger.warn(`Failed to check for updates for the ${type} ${installedMetaData.name}. The provided updateUrl leads to content with invalid metadata.`);
                return null;
            }

            if (Helpers.isNewerVersion(extractedMetaData.version, installedMetaData.version)) {
                this.logger.info(`New update found for plugin ${installedMetaData.name} (v${installedMetaData.version} -> v${extractedMetaData.version})`)

                let registryVersion = null;
                if (type === "plugin") {
                    registryVersion = await this.getRegistryPluginVersion(itemFile);
                }
                
                return {
                    hasUpdate: true,
                    newContent: responseText,
                    newMetaData: extractedMetaData,
                    installedMetaData,
                    registryVersion,
                    updateUrl: safeUpdateUrl
                };
            }
            return { hasUpdate: false, installedMetaData };
        } catch (error) {
            this.logger.error(`Error checking updates for ${itemFile}: ${(error as Error).message}`);
            return null;
        }
    }

    private static async getRegistryPluginVersion(itemFile: string): Promise<string | null> {
        let registryData = await this.fetchMods();
        let registryPlugins = registryData.plugins as unknown[] || [];
        const plugin = registryPlugins.find(p => (p as RegistryMetaData).download?.endsWith(itemFile)) as RegistryMetaData | undefined;
        return plugin ? plugin.version : null;
    }
}
    
export default ModManager;