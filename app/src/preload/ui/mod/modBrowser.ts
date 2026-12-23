import { modClient } from "../../api/modClient";
import { alertAPI } from "../../api/alert";
import Helpers from "../../../utils/Helpers";
import { sanitizeHttpsUrl } from "../../../utils/WebSecurity";
import { getModsTabTemplate } from "../../../components/marketplace-tab/marketplaceTab";
import { getModItemTemplate } from "../../../components/marketplace-item/marketplaceItem";
import { getBackButton } from "../../../components/back-btn/backBtn";
import { SELECTORS, CLASSES } from "../../../constants";
import { getLogger } from "../../../utils/logger";
import { modController } from "./modController";

const logger = getLogger("ModBrowser");

export function setupBrowseModsButton(): void {
    Helpers.waitForElm('#browsePluginsThemesBtn').then(() => {
        const btn = document.getElementById("browsePluginsThemesBtn");
        btn?.addEventListener("click", browseMods);
    }).catch(() => {});
}

function setupSearchBar(): void {
    const searchInput = document.querySelector(SELECTORS.SEARCH_INPUT) as HTMLInputElement;
    const addonsContainer = document.querySelector(SELECTORS.ADDONS_LIST_CONTAINER);
    
    if (!searchInput || !addonsContainer) return;
    
    searchInput.addEventListener("input", () => {
        const filter = searchInput.value.trim().toLowerCase();
        const modItems = addonsContainer.querySelectorAll(SELECTORS.ADDON_CONTAINER);
        
        modItems.forEach((item) => {
            const name = item.querySelector(SELECTORS.NAME_CONTAINER)?.textContent?.toLowerCase() || "";
            const description = item.querySelector(SELECTORS.DESCRIPTION_ITEM)?.textContent?.toLowerCase() || "";
            const type = item.querySelector(SELECTORS.TYPES_CONTAINER)?.textContent?.toLowerCase() || "";
            
            const match = name.includes(filter) || description.includes(filter) || type.includes(filter);
            (item as HTMLElement).style.display = match ? "" : "none";
        });
    });
}

/**
 * Adds a mod to the list. The button acts on the link it was made for, never on what its attributes say
 * when it's clicked (any script on the page can change those), and only for a real click.
 */
function addMod(modsList: HTMLElement, template: string, link: string, type: "plugin" | "theme", installed: boolean): void {
    modsList.insertAdjacentHTML("beforeend", template);
    const btn = modsList.lastElementChild?.querySelector(".modActionBtn");
    if (!btn) return;
    let busy = false;
    btn.addEventListener("click", async (event) => {
        if (!event.isTrusted || busy) return;
        busy = true;
        try {
            if (installed) await modController.removeModUI(Helpers.getFileNameFromUrl(link), type);
            else await modClient.downloadMod(link, type);
            installed = !installed;
            btn.classList.toggle(CLASSES.INSTALL_BUTTON, !installed);
            btn.classList.toggle(CLASSES.UNINSTALL_BUTTON, installed);
            const label = installed ? "Uninstall" : "Install";
            btn.setAttribute("title", label);
            if (btn.childNodes[1]) btn.childNodes[1].textContent = label;
        } catch (err) {
            logger.error(`Couldn't ${installed ? "uninstall" : "install"} ${link}: ${err}`);
            void alertAPI.showAlert("error", installed ? "Couldn't uninstall it" : "Couldn't install it",
                installed ? `The ${type} is still installed. Try again.` : `The ${type} wasn't installed. Check your connection and try again.`, ["OK"]);
        } finally {
            busy = false;
        }
    });
}

export async function browseMods(): Promise<void> {
    const settingsContent = document.querySelector(SELECTORS.SETTINGS_CONTENT);
    if (!settingsContent) return;
    
    settingsContent.innerHTML = getModsTabTemplate();
    const [mods, installedPluginsList, installedThemesList] = await Promise.all([
        modClient.fetchMods(),
        modClient.listPlugins(),
        modClient.listThemes(),
    ]);
    const installedPlugins = new Set(installedPluginsList.map((p) => p.fileName));
    const installedThemes = new Set(installedThemesList.map((t) => t.fileName));
    const modsList = document.getElementById("mods-list");
    if (!modsList) return;
    
    for (const plugin of (mods.plugins as any[]) || []) {
        const safeDownload = sanitizeHttpsUrl(plugin?.download);
        if (!safeDownload) continue;
        const installed = installedPlugins.has(Helpers.getFileNameFromUrl(safeDownload));
        const template = await getModItemTemplate({ ...plugin, download: safeDownload }, "Plugin", installed);
        addMod(modsList, template, safeDownload, "plugin", installed);
    }

    for (const theme of (mods.themes as any[]) || []) {
        const safeDownload = sanitizeHttpsUrl(theme?.download);
        if (!safeDownload) continue;
        const installed = installedThemes.has(Helpers.getFileNameFromUrl(safeDownload));
        const template = await getModItemTemplate({ ...theme, download: safeDownload }, "Theme", installed);
        addMod(modsList, template, safeDownload, "theme", installed);
    }
    
    setupSearchBar();
    
    const horizontalNavs = document.querySelectorAll(SELECTORS.HORIZONTAL_NAV);
    if (horizontalNavs[1]) {
        horizontalNavs[1].innerHTML = getBackButton();
        document.getElementById("back-btn")?.addEventListener("click", () => {
            location.hash = '#/';
            setTimeout(() => location.hash = '#/settings', 0);
        });
    }
}