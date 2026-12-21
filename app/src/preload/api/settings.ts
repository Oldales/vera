import { ipcRenderer } from 'electron';
import PluginOption from '../../interfaces/PluginSettingSchema';
import { ENHANCED_PLUGINS_API, FILE_EXTENSIONS } from "../../constants";
import { getLogger } from "../../utils/logger";
import { isSafeFilename } from "../../utils/WebSecurity";

const logger = getLogger("settingsAPI");

export const shareableKeyNames = ["tmdbKey", "mdblistKey", "tvdbKey"];

export function sharedKeyOwners(saved: unknown, profile: string | null): Record<string, string> {
    const owners: Record<string, string> = Object.create(null);
    if (typeof saved !== "string" || !saved) return owners;
    try {
        const user = JSON.parse(profile || "null")?.auth?.user;
        const record = JSON.parse(saved);
        if (!user?._id || record?.account !== (user.parent_id || user._id)) return owners;
        for (const key of shareableKeyNames) {
            const entry = record[key];
            if (typeof entry?.v === "string" && entry.v.trim() && typeof entry.from === "string") owners[key] = entry.from;
        }
    } catch {
        // The caller can still display and edit the member's own keys.
    }
    return owners;
}
    
function isValidPluginSchema(schema: any): schema is PluginOption[] {
    if (!Array.isArray(schema)) return false;

    return schema.every(item => {
        if (typeof item !== 'object' || item === null) return false;

        if (typeof item.key !== 'string' || item.key.trim() === '') return false;
        if (typeof item.label !== 'string') return false;
        
        const validTypes = ['input', 'toggle', 'select'];
        if (!validTypes.includes(item.type)) return false;

        if (item.description !== undefined && typeof item.description !== 'string') return false;
        
        if (item.type === 'select') {
            if (!Array.isArray(item.options)) return false;
            
            const validOptions = item.options.every((opt: any) => 
                typeof opt === 'object' && opt !== null && typeof opt.label === 'string' && 'value' in opt
            );
            if (!validOptions) return false;
        }

        return true;
    });
}

export const settingsAPI = {
    getSharedKeyOwners: async () => {
        const saved = await ipcRenderer.invoke(ENHANCED_PLUGINS_API.GET_SETTING, "dxbi", "veraBorrowedKey").catch(() => null);
        return sharedKeyOwners(saved, localStorage.getItem("profile"));
    },
    getSetting: (pluginFileName: string, key: string) => {
        if (!isSafeFilename(pluginFileName)) return Promise.reject(new Error("Invalid plugin file name."));
        return ipcRenderer.invoke(ENHANCED_PLUGINS_API.GET_SETTING, pluginFileName, key);
    },
    getSettings: (pluginFileName: string) => {
        if (!isSafeFilename(pluginFileName)) return Promise.reject(new Error("Invalid plugin file name."));
        return ipcRenderer.invoke(ENHANCED_PLUGINS_API.GET_SETTINGS, pluginFileName);
    },
    saveSetting: (pluginFileName: string, key: string, value: any) => {
        if (!isSafeFilename(pluginFileName)) return Promise.resolve(false);
        return ipcRenderer.invoke(ENHANCED_PLUGINS_API.SAVE_SETTING, pluginFileName, key, value);
    },
    registerSettings: (pluginFileName: string, pluginSchema: PluginOption[]) => {
        if (!isSafeFilename(pluginFileName)) {
            logger.error("Invalid plugin file name provided for settings registration.");
            return Promise.reject(new Error("Invalid plugin file name."));
        }
        if(!isValidPluginSchema(pluginSchema)) {
            logger.error(`Invalid plugin options schema provided by ${pluginFileName}. Registration failed.`);
            return Promise.reject(new Error("Invalid plugin options schema. Ensure it follows the correct structure."));
        }
                
        const optionsBtn = document.getElementById(`${pluginFileName}${FILE_EXTENSIONS.PLUGIN}-settings`);
        if(optionsBtn) {
            optionsBtn.style.display = 'flex';
        }
        return ipcRenderer.invoke(ENHANCED_PLUGINS_API.REGISTER_SETTINGS, pluginFileName, pluginSchema);
    },
    getRegisteredSettings: (pluginFileName: string) => {
        if (!isSafeFilename(pluginFileName)) return Promise.reject(new Error("Invalid plugin file name."));
        return ipcRenderer.invoke(ENHANCED_PLUGINS_API.GET_REGISTERED_SETTINGS, pluginFileName);
    },
    clearRegisteredSettings: (pluginFileName: string) => {
        if (!isSafeFilename(pluginFileName)) return Promise.resolve(false);
        return ipcRenderer.invoke(ENHANCED_PLUGINS_API.CLEAR_REGISTERED_SETTINGS, pluginFileName);
    },
    onSettingsSaved: (pluginFileName: string, callback: (newSettings: any) => void) => {
        if (!isSafeFilename(pluginFileName)) return;
        const channel = `${ENHANCED_PLUGINS_API.ON_SETTINGS_SAVED}:${pluginFileName}`;
        
        ipcRenderer.removeAllListeners(channel);
        
        ipcRenderer.on(channel, (_event, newSettings) => {
            callback(newSettings);
        });
    }
};
