import { modClient } from "../../api/modClient";
import Helpers from "../../../utils/Helpers";
import { sanitizeHttpsUrl } from "../../../utils/WebSecurity";
import { getModsTabTemplate } from "../../../components/marketplace-tab/marketplaceTab";
import { getModItemTemplate } from "../../../components/marketplace-item/marketplaceItem";
import { getBackButton } from "../../../components/back-btn/backBtn";
import { SELECTORS, CLASSES } from "../../../constants";
import { modController } from "./modController";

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
        modsList.insertAdjacentHTML("beforeend", template);
    }

    for (const theme of (mods.themes as any[]) || []) {
        const safeDownload = sanitizeHttpsUrl(theme?.download);
        if (!safeDownload) continue;
        const installed = installedThemes.has(Helpers.getFileNameFromUrl(safeDownload));
        const template = await getModItemTemplate({ ...theme, download: safeDownload }, "Theme", installed);
        modsList.insertAdjacentHTML("beforeend", template);
    }
    
    const actionBtns = document.querySelectorAll(".modActionBtn");
    actionBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
            const safeLink = sanitizeHttpsUrl(btn.getAttribute("data-link"));
            const type = btn.getAttribute("data-type")?.toLowerCase() as "plugin" | "theme";
            if (!safeLink || (type !== "plugin" && type !== "theme")) return;
            
            if (btn.getAttribute("title") === "Install") {
                void modClient.downloadMod(safeLink, type);
                btn.classList.remove(CLASSES.INSTALL_BUTTON);
                btn.classList.add(CLASSES.UNINSTALL_BUTTON);
                btn.setAttribute("title", "Uninstall");
                if (btn.childNodes[1]) btn.childNodes[1].textContent = "Uninstall";
            } else {
                modController.removeModUI(Helpers.getFileNameFromUrl(safeLink), type);
                btn.classList.remove(CLASSES.UNINSTALL_BUTTON);
                btn.classList.add(CLASSES.INSTALL_BUTTON);
                btn.setAttribute("title", "Install");
                if (btn.childNodes[1]) btn.childNodes[1].textContent = "Install";
            }
        });
    });
    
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