import Helpers from "../../utils/Helpers";
import logger from "../../utils/logger";
import { STORAGE_KEYS, TIMEOUTS } from "../../constants";
import { modClient } from "../api/modClient";
import { modController } from "../ui/mod/modController";

export function initializeUserSettings(): void {
    const defaults: Record<string, string> = {
        [STORAGE_KEYS.ENABLED_PLUGINS]: "[]",
        [STORAGE_KEYS.CHECK_UPDATES_ON_STARTUP]: "true",
        [STORAGE_KEYS.DISCORD_RPC]: "false",
    };

    for (const [key, defaultValue] of Object.entries(defaults)) {
        if (!localStorage.getItem(key)) {
            localStorage.setItem(key, defaultValue);
        }
    }

    // Vera is built in: switched on the first time the app runs (it can still be switched off
    // under Settings → Vera → Plugins, and stays off then)
    if (!localStorage.getItem(BUILT_IN_ENABLED_KEY)) {
        const enabled: string[] = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
        if (!enabled.includes(BUILT_IN_PLUGIN)) enabled.push(BUILT_IN_PLUGIN);
        localStorage.setItem(STORAGE_KEYS.ENABLED_PLUGINS, JSON.stringify(enabled));
        localStorage.setItem(BUILT_IN_ENABLED_KEY, "1");
    }
    cleanupLegacyVeraPluginSetting();
}

const BUILT_IN_PLUGIN = "dxbi.plugin.js";
function cleanupLegacyVeraPluginSetting(): void {
    try {
        const raw = localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS);
        if (raw) {
            const enabled: unknown = JSON.parse(raw);
            if (Array.isArray(enabled) && enabled.includes("0-vera.plugin.js")) {
                localStorage.setItem(
                    STORAGE_KEYS.ENABLED_PLUGINS,
                    JSON.stringify(enabled.filter((p) => p !== "0-vera.plugin.js")),
                );
            }
        }
        localStorage.removeItem("veraBuiltInEnabled");
    } catch { /* ignore */ }
}
const BUILT_IN_ENABLED_KEY = "dxbiBuiltInEnabled";

export function reloadServer(): void {
    setTimeout(() => {
        Helpers._eval(`core.dispatch({ action: 'StreamingServer', args: { action: 'Reload' } });`);
        logger.info("Stremio streaming server reloaded.");
    }, TIMEOUTS.SERVER_RELOAD_DELAY);
}

export async function applyUserTheme(): Promise<void> {
    const currentTheme = localStorage.getItem(STORAGE_KEYS.CURRENT_THEME);

    if (!currentTheme || currentTheme === "Default") {
        localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
        return;
    }

    const themeData = await modClient.getThemeContent(currentTheme);
    if (!themeData) {
        localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
        return;
    }

    document.getElementById("activeTheme")?.remove();
    const themeElement = document.createElement("style");
    themeElement.id = "activeTheme";
    themeElement.textContent = themeData.css;
    document.head.appendChild(themeElement);
}

export async function loadEnabledPlugins(): Promise<void> {
    const pluginsToLoad = await modClient.listPlugins();
    const enabledPlugins: string[] = JSON.parse(
        localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]",
    );

    for (const plugin of pluginsToLoad) {
        if (enabledPlugins.includes(plugin.fileName)) {
            await modController.loadPlugin(plugin.fileName);
        }
    }
}
