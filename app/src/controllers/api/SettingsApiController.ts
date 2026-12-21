import { ipcMain } from 'electron';
import PluginOption from '../../interfaces/PluginSettingSchema';
import { ENHANCED_PLUGINS_API, FILE_EXTENSIONS } from '../../constants';
import Properties from '../../core/Properties';
import logger from '../../utils/logger';
import { existsSync, readFileSync, writeFileSync } from 'fs';

const registeredPluginSchemas: Record<string, PluginOption[]> = {};
const pluginConfigCache = new Map<string, Record<string, any>>();

function configPathOf(pluginFileName: string): string {
    return `${Properties.pluginsPath}//${pluginFileName}${FILE_EXTENSIONS.PLUGIN_CONFIG}`;
}

function readCachedConfig(pluginFileName: string): Record<string, any> | null {
    const cached = pluginConfigCache.get(pluginFileName);
    if (cached) return cached;
    const p = configPathOf(pluginFileName);
    if (!existsSync(p)) return null;
    const parsed = JSON.parse(readFileSync(p, 'utf-8')) || {};
    pluginConfigCache.set(pluginFileName, parsed);
    return parsed;
}

export function setupPluginSettingsAPI() {
    ipcMain.handle(ENHANCED_PLUGINS_API.GET_SETTING, (_, pluginFileName, key) => {
        const jsonConfig = readCachedConfig(pluginFileName);
        if (!jsonConfig) {
            logger.warn(`No config found for plugin ${pluginFileName}`);
            writeFileSync(configPathOf(pluginFileName), JSON.stringify({}));
            pluginConfigCache.set(pluginFileName, {});
            return Promise.reject(new Error(`No config found (${pluginFileName}${FILE_EXTENSIONS.PLUGIN_CONFIG})!`));
        }

        return jsonConfig[key] ?? null;
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.GET_SETTINGS, (_, pluginFileName) => {
        const jsonConfig = readCachedConfig(pluginFileName);
        if (!jsonConfig) {
            logger.warn(`No config found for plugin ${pluginFileName}`);
            writeFileSync(configPathOf(pluginFileName), JSON.stringify({}));
            pluginConfigCache.set(pluginFileName, {});
            return Promise.reject(new Error(`No config found (${pluginFileName}${FILE_EXTENSIONS.PLUGIN_CONFIG})!`));
        }

        return jsonConfig ?? {};
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.SAVE_SETTING, (event, pluginFileName, key, value) => {
        if (typeof pluginFileName !== 'string' || typeof key !== 'string') return false;

        const current = readCachedConfig(pluginFileName);
        if (!current) {
            logger.info(`No config found for plugin ${pluginFileName}. Creating new config file with setting ${key}.`);
        }
        const updated = { ...(current || {}), [key]: value };

        writeFileSync(configPathOf(pluginFileName), JSON.stringify(updated, null, 2));
        pluginConfigCache.set(pluginFileName, updated);

        const channel = `${ENHANCED_PLUGINS_API.ON_SETTINGS_SAVED}:${pluginFileName}`;
        event.sender.send(channel, updated);

        return true;
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.REGISTER_SETTINGS, (_, pluginFileName, pluginSchema) => {
        if (typeof pluginFileName !== 'string' || !Array.isArray(pluginSchema)) {
            logger.error("Invalid plugin options schema received. Expected an array of options.");
            return Promise.reject(new Error("Invalid plugin options schema. Ensure it follows the correct structure."));
        }

        let pluginFile = existsSync(`${Properties.pluginsPath}//${pluginFileName}${FILE_EXTENSIONS.PLUGIN}`);
        if(!pluginFile) {
            logger.error(`Plugin file not found for registering options: ${pluginFileName}${FILE_EXTENSIONS.PLUGIN}`);
            return Promise.reject(new Error("Plugin file not found."));
        }

        let configFileExists = existsSync(configPathOf(pluginFileName));
        if(!configFileExists) {
            logger.info(`No config found for plugin ${pluginFileName}. Creating new config file.`);
            writeFileSync(configPathOf(pluginFileName), JSON.stringify({}));
            pluginConfigCache.set(pluginFileName, {});
        }
        
        if(registeredPluginSchemas[pluginFileName]) {
            return Promise.reject(`Plugin ${pluginFileName} already has a settings schema registered!`);
        }

        registeredPluginSchemas[pluginFileName] = pluginSchema;
        logger.info(`Registered ${pluginSchema.length} options for plugin ${pluginFileName}`);
        
        return true;
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.CLEAR_REGISTERED_SETTINGS, (_, pluginFileName) => {
        if(registeredPluginSchemas[pluginFileName]) {
            delete registeredPluginSchemas[pluginFileName];
            return true;
        }

        return false;
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.GET_REGISTERED_SETTINGS, (_, pluginFileName) => {
        if (typeof pluginFileName !== 'string') {
            logger.error("Invalid plugin file name received for getting options.");
            return Promise.reject("Invalid plugin file name.");
        }
        
        return registeredPluginSchemas[pluginFileName] || null;
    });
}