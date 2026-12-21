import { ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../../constants";
import type { MetaData } from "../../interfaces/MetaData";

export interface InstalledModEntry {
    fileName: string;
    meta: MetaData | null;
}

export interface ModUpdateData {
    hasUpdate: boolean;
    newContent?: string;
    newMetaData?: MetaData;
    installedMetaData?: MetaData;
    registryVersion?: string | null;
    updateUrl?: string;
}

export const modClient = {
    listPlugins: (): Promise<InstalledModEntry[]> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_LIST_PLUGINS),
    listThemes: (): Promise<InstalledModEntry[]> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_LIST_THEMES),
    getPluginContent: (fileName: string): Promise<string | null> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_GET_PLUGIN_CONTENT, fileName),
    getThemeContent: (fileName: string): Promise<{ css: string; meta: MetaData | null } | null> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_GET_THEME_CONTENT, fileName),
    openFolder: (which: "themes" | "plugins"): Promise<void> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_OPEN_FOLDER, which),
    deleteModFile: (fileName: string, type: "plugin" | "theme"): Promise<void> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_DELETE, fileName, type),
    saveModFile: (fileName: string, type: "plugin" | "theme", content: string): Promise<void> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_SAVE, fileName, type, content),
    fetchMods: (): Promise<{ plugins: unknown[]; themes: unknown[] }> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_FETCH_REGISTRY),
    downloadMod: (modLink: string, type: "plugin" | "theme"): Promise<string> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_DOWNLOAD, modLink, type),
    checkUpdateData: (itemFile: string): Promise<ModUpdateData | null> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_CHECK_UPDATE, itemFile),
    openExternalHttps: (url: string): Promise<void> =>
        ipcRenderer.invoke(IPC_CHANNELS.MOD_OPEN_EXTERNAL, url),
};
