import { ipcRenderer } from "electron";
import { modClient } from "../../api/modClient";
import { settingsBuilder } from "../settings/settingsBuilder";
import helpers from '../../../utils/Helpers';
import { sanitizeHttpsUrl } from "../../../utils/WebSecurity";
import { getLogger } from "../../../utils/logger";
import { STORAGE_KEYS, SELECTORS, CLASSES, FILE_EXTENSIONS } from "../../../constants";
import { settingsAPI, shareableKeyNames } from "../../api/settings";
import { isNewLayout } from "../settings/newSettings";
import { pluginOptionsModal } from "../../../components/plugin-settings-modal/pluginSettingsModal";
import PluginSettingSchema from "../../../interfaces/PluginSettingSchema";

const logger = getLogger("ModController");

/** The plugin each switch was made for: its "name" can be changed by any script on the page */
const toggleNames = new WeakMap<Element, string>();

export const modController = {
    rememberToggle: (toggle: Element, pluginName: string): void => {
        toggleNames.set(toggle, pluginName);
    },

    loadPlugin: async (pluginName: string): Promise<void> => {
        if (document.getElementById(pluginName)) return;

        const pluginContent = await modClient.getPluginContent(pluginName);
        if (!pluginContent) {
            logger.error(`Plugin file not found or empty: ${pluginName}`);
            return;
        }

        const pluginBaseName = pluginName.split(FILE_EXTENSIONS.PLUGIN)[0];

        // (Vera REV 189: everything before the plugin on its first line, and the script named for the plugin's file, so
        // an error's stack says "dxbi.plugin.js:1234" at the plugin's own line 1234, which the problem log can keep)
        const api = [
            `logger: { info: (message) => window.StremioEnhancedAPI.info('${pluginBaseName}', message), ` +
                `warn: (message) => window.StremioEnhancedAPI.warn('${pluginBaseName}', message), ` +
                `error: (message) => window.StremioEnhancedAPI.error('${pluginBaseName}', message) }`,
            `getSetting: (key) => window.StremioEnhancedAPI.getSetting('${pluginBaseName}', key)`,
            `getSettings: () => window.StremioEnhancedAPI.getSettings('${pluginBaseName}')`,
            `saveSetting: (key, value) => window.StremioEnhancedAPI.saveSetting('${pluginBaseName}', key, value)`,
            `registerSettings: (schema) => window.StremioEnhancedAPI.registerSettings('${pluginBaseName}', schema)`,
            `onSettingsSaved: (callback) => window.StremioEnhancedAPI.onSettingsSaved('${pluginBaseName}', callback)`,
            `showAlert: window.StremioEnhancedAPI.showAlert`,
            `showPrompt: (title, message, defaultValue) => window.StremioEnhancedAPI.showPrompt('${pluginBaseName}', title, message, defaultValue)`,
        ].join(", ");
        const sourceName = /^[\w.-]{1,80}$/.test(pluginName) ? `\n//# sourceURL=${pluginName}` : "";
        const scopedScript = `(function() { const StremioEnhancedAPI = { ${api} }; try { ${pluginContent}
            } catch (err) {
                console.error('[ModController] Plugin crashed: ${pluginName}', err);
            }
        })();${sourceName}
        `;

        const script = document.createElement("script");
        script.textContent = scopedScript;
        script.id = pluginName;
        document.body.appendChild(script);
        
        const enabledPlugins = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
        if (!enabledPlugins.includes(pluginName)) {
            enabledPlugins.push(pluginName);
            localStorage.setItem(STORAGE_KEYS.ENABLED_PLUGINS, JSON.stringify(enabledPlugins));
        }
        logger.info(`Plugin ${pluginName} loaded!`);
    },
    
    unloadPlugin: (pluginName: string): void => {
        document.getElementById(pluginName)?.remove();
        
        let enabledPlugins = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
        enabledPlugins = enabledPlugins.filter((x: string) => x !== pluginName);
        localStorage.setItem(STORAGE_KEYS.ENABLED_PLUGINS, JSON.stringify(enabledPlugins));
        
        logger.info(`Plugin ${pluginName} unloaded!`);
    },

    removeModUI: async (fileName: string, type: "plugin" | "theme"): Promise<void> => {
        await modClient.deleteModFile(fileName, type);

        if (type === "plugin") {
            let enabledPlugins = JSON.parse(localStorage.getItem(STORAGE_KEYS.ENABLED_PLUGINS) || "[]");
            if (enabledPlugins.includes(fileName)) {
                enabledPlugins = enabledPlugins.filter((x: string) => x !== fileName);
                localStorage.setItem(STORAGE_KEYS.ENABLED_PLUGINS, JSON.stringify(enabledPlugins));
            }
        } else if (type === "theme") {
            if (localStorage.getItem(STORAGE_KEYS.CURRENT_THEME) === fileName) {
                localStorage.setItem(STORAGE_KEYS.CURRENT_THEME, "Default");
                document.getElementById("activeTheme")?.remove();
            }
        }
    },

    bindTogglePluginListener: (): void => {
        helpers.waitForElm(SELECTORS.PLUGINS_CATEGORY).then((container) => {
            const el = container as HTMLElement;
            if (el.dataset?.pluginToggleBound === "1") return;
            if (el.dataset) el.dataset.pluginToggleBound = "1";

            // Use event delegation because plugin rows are populated asynchronously via IPC
            // (and may be re-added after an in-place plugin update).
            el.addEventListener("click", (e) => {
                if (!e.isTrusted) return;
                const target = e.target as HTMLElement | null;
                const toggle = target?.closest?.(".plugin") as HTMLElement | null;
                if (!toggle || (typeof el.contains === "function" && !el.contains(toggle))) return;

                const pluginName = toggleNames.get(toggle);
                if (!pluginName) return;
                toggle.classList.toggle(CLASSES.CHECKED);

                if (toggle.classList.contains(CLASSES.CHECKED)) {
                    void modController.loadPlugin(pluginName);
                } else {
                    modController.unloadPlugin(pluginName);
                    settingsAPI.clearRegisteredSettings(pluginName.split(FILE_EXTENSIONS.PLUGIN)[0]);
                    modController._showReloadWarning();
                }
            });
        }).catch(err => logger.error(`Failed to setup plugin listeners: ${err}`));
    },

    bindPluginOptionsListeners: (): void => {
        helpers.waitForElm(SELECTORS.PLUGINS_CATEGORY).then(() => {
            const container = document.querySelector(SELECTORS.PLUGINS_CATEGORY);
            if (!container) return;

            container.addEventListener('click', async (e) => {
                const target = e.target as HTMLElement;
                const settingsBtn = target.closest('[id$="-settings"]');

                if (settingsBtn) {
                    const btnId = settingsBtn.getAttribute('id');
                    if (!btnId) return;

                    const pluginName = btnId.replace('-settings', '');
                    const pluginBaseName = pluginName.split(FILE_EXTENSIONS.PLUGIN)[0]; 

                    // In Stremio's redesigned Settings, dx.bi's own options have their own page
                    if (pluginBaseName === 'dxbi' && isNewLayout()) {
                        location.hash = '#/settings/dxbi-customise';
                        return;
                    }

                    const schema = await settingsAPI.getRegisteredSettings(pluginBaseName);
                    if (!schema) {
                        logger.warn(`No schema found for ${pluginBaseName}`);
                        return;
                    }

                    const currentValues: Record<string, any> = {};
                    for (const setting of schema) {
                        let userValue = await settingsAPI.getSetting(pluginBaseName, setting.key);
                        if (userValue === undefined || userValue === null) userValue = setting.defaultValue;

                        currentValues[setting.key] = userValue;
                    }

                    const sharedBy = pluginBaseName === 'dxbi' ? await settingsAPI.getSharedKeyOwners() : {};
                    const modalHtml = pluginOptionsModal.getTemplate(pluginName, schema, currentValues, sharedBy);
                    const modalId = `${pluginName.replace(/[^a-zA-Z0-9]/g, '')}-settings-modal`;
                    
                    document.getElementById(modalId)?.remove(); 

                    document.body.insertAdjacentHTML('beforeend', modalHtml);

                    const modalElement = document.getElementById(modalId);
                    if (!modalElement) return;
                    pluginOptionsModal.wire(modalElement);

                    const toggles = modalElement.querySelectorAll('.plugin-setting-toggle');
                    toggles.forEach(toggle => {
                        toggle.addEventListener('click', () => {
                            toggle.classList.toggle(CLASSES.CHECKED);
                        });
                    });

                    const handleCloseAndSave = () => {
                        schema.forEach(async (setting: PluginSettingSchema) => {
                            let value: any;
                            const element = modalElement.querySelector(`[data-key="${setting.key}"]`);
                            
                            if (!element) return;

                            if (setting.type === 'toggle') {
                                value = element.classList.contains(CLASSES.CHECKED);
                            } else if (setting.type === 'input' || setting.type === 'select') {
                                value = (element as HTMLInputElement | HTMLSelectElement).value;
                            }

                            if (value !== undefined) {
                                if (pluginBaseName === 'dxbi' && shareableKeyNames.includes(setting.key) && value === (currentValues[setting.key] ?? '')) return;
                                let currentValue = await settingsAPI.getSetting(pluginBaseName, setting.key);
                                if(currentValue != value) settingsAPI.saveSetting(pluginBaseName, setting.key, value);
                            }
                        });

                        modalElement.remove();
                    };

                    modalElement.querySelector('.close-button-container-cmxAp')?.addEventListener('click', handleCloseAndSave);
                    document.getElementById(`${modalId}-close-btn`)?.addEventListener('click', handleCloseAndSave);
                }
            });
        }).catch(err => logger.error(`Failed to setup plugin options listeners: ${err}`));
    },

    bindFolderButtons: (): void => {
        helpers.waitForElm("#openthemesfolderBtn").then(() => {
            document.getElementById("openthemesfolderBtn")?.addEventListener("click", () =>
                void modClient.openFolder("themes"));
        });

        helpers.waitForElm("#openpluginsfolderBtn").then(() => {
            document.getElementById("openpluginsfolderBtn")?.addEventListener("click", () =>
                void modClient.openFolder("plugins"));
        });
    },
        
    scrollListener: (): void => {
        helpers.waitForElm('div > div[title="Vera"]').then(() => {
            const enhanced = document.getElementById('enhanced');
            const enhancedNav = document.querySelector('div > div[title="Vera"]');
            if (!enhanced || !enhancedNav) return;

            enhancedNav.addEventListener("click", () => {
                document.querySelector("#enhanced > div")?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                settingsBuilder.activeSection(enhancedNav);
            });
            
            const observer = new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) settingsBuilder.activeSection(enhancedNav);
                    else enhancedNav.classList.remove(CLASSES.SELECTED);
                });
            }, { threshold: 0.1 });
        
            observer.observe(enhanced);
        });
    },
    
    checkForItemUpdatesUI: async (itemFile: string): Promise<void> => {
        const updateData = await modClient.checkUpdateData(itemFile);
        if (!updateData) return;

        const type = itemFile.endsWith(FILE_EXTENSIONS.THEME) ? "theme" : "plugin";

        if (updateData.hasUpdate && updateData.newMetaData && updateData.newContent && updateData.installedMetaData) {
            const updateButton = document.getElementById(`${itemFile}-update`);
            if (!updateButton) return;

            updateButton.style.display = "flex";
            updateButton.addEventListener("click", async (event) => {
                if (!event.isTrusted) return;
                
                // Warn about non-registry updates for plugins
                if (type === "plugin" && updateData.registryVersion !== updateData.newMetaData!.version) {
                    const result = await ipcRenderer.invoke(
                        'show-alert', "warning", "Confirm Update", 
                        `This update for ${updateData.installedMetaData!.name} version (v${updateData.newMetaData!.version}) isn't submitted to the registry (Community Marketplace) yet, and thus has not been confirmed safe.\n\nAre you sure you want to update? It's recommended to read the source code of the update before updating.`, 
                        ["Yes", "No", "View Source Code"]
                    );

                    if (result === 0) {
                        await modController._applyUpdate(type, itemFile, updateData.newContent!, updateData.newMetaData!);
                    } else if (result === 2) {
                        const safeUpdateUrl = sanitizeHttpsUrl(updateData.updateUrl);
                        if (safeUpdateUrl) void modClient.openExternalHttps(safeUpdateUrl);
                        else logger.warn(`Refusing to open non-HTTPS update URL for ${itemFile}`);
                    }
                } else {
                    await modController._applyUpdate(type, itemFile, updateData.newContent!, updateData.newMetaData!);
                }
            });
        }
    },

    _showReloadWarning: (): void => {
        if (document.getElementById("plugin-reload-warning")) return;
        
        const container = document.querySelector(SELECTORS.PLUGINS_CATEGORY);
        if (!container) return;

        const paragraph = document.createElement("p");
        paragraph.id = "plugin-reload-warning";
        paragraph.style.color = "white";
        
        const link = document.createElement("a");
        link.style.color = "var(--primary-accent-color)";
        link.style.cursor = "pointer";
        link.style.fontWeight = "bold";
        link.textContent = "here";
        link.addEventListener("click", () => { location.reload(); });
        
        paragraph.appendChild(document.createTextNode("Reload is required to disable plugins. Click "));
        paragraph.appendChild(link);
        paragraph.appendChild(document.createTextNode(" to reload."));
        
        container.appendChild(paragraph);
    },

    _applyUpdate: async (type: "plugin" | "theme", itemFile: string, newContent: string, newMetaData: any): Promise<void> => {
        await modClient.saveModFile(itemFile, type, newContent);
        settingsBuilder.removeItem(itemFile);
        settingsBuilder.addItem(type, itemFile, newMetaData);
        logger.info("Update successful!");
    }
};
