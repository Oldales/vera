import { type BrowserWindow, ipcMain } from 'electron';
import PluginOption from '../../interfaces/PluginSettingSchema';
import { ENHANCED_PLUGINS_API, FILE_EXTENSIONS } from '../../constants';
import Properties from '../../core/Properties';
import logger from '../../utils/logger';
import { assertTrustedIpcSender } from '../../utils/IpcSender';
import { isSafeFilename, resolveContainedPath } from '../../utils/Security';
import { existsSync, readFileSync, writeFileSync } from 'fs';

const registeredPluginSchemas = new Map<string, PluginOption[]>();
const pluginConfigCache = new Map<string, Record<string, any>>();
const FORBIDDEN_SETTING_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function resolvePluginConfigPath(pluginFileName: unknown): string | null {
    if (!isSafeFilename(pluginFileName)) return null;
    return resolveContainedPath(Properties.pluginsPath, `${pluginFileName}${FILE_EXTENSIONS.PLUGIN_CONFIG}`);
}

function resolvePluginScriptPath(pluginFileName: unknown): string | null {
    if (!isSafeFilename(pluginFileName)) return null;
    return resolveContainedPath(Properties.pluginsPath, `${pluginFileName}${FILE_EXTENSIONS.PLUGIN}`);
}

function readCachedConfig(pluginFileName: string, configPath: string): Record<string, any> | null {
    const cached = pluginConfigCache.get(pluginFileName);
    if (cached) return cached;
    if (!existsSync(configPath)) return null;
    const parsed = JSON.parse(readFileSync(configPath, 'utf-8')) || {};
    pluginConfigCache.set(pluginFileName, parsed);
    return parsed;
}

export interface PluginSettingsSenderOptions {
    getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
    getMiniWindow?: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null;
}

export function setupPluginSettingsAPI(senderOptions: PluginSettingsSenderOptions) {
    const readSenderOpts = { ...senderOptions, allowMini: true };
    const writeSenderOpts = { ...senderOptions, allowMini: false };

    ipcMain.handle(ENHANCED_PLUGINS_API.GET_SETTING, (event, pluginFileName, key) => {
        assertTrustedIpcSender(event, readSenderOpts, ENHANCED_PLUGINS_API.GET_SETTING);
        const configPath = resolvePluginConfigPath(pluginFileName);
        if (!configPath || typeof key !== 'string' || FORBIDDEN_SETTING_KEYS.has(key)) {
            logger.warn(`Rejected invalid plugin setting request for: ${String(pluginFileName)}`);
            return Promise.reject(new Error("Invalid plugin file name or setting key."));
        }
        const jsonConfig = readCachedConfig(pluginFileName, configPath);
        if (!jsonConfig) {
            logger.warn(`No config found for plugin ${pluginFileName}`);
            writeFileSync(configPath, JSON.stringify({}));
            pluginConfigCache.set(pluginFileName, {});
            return Promise.reject(new Error(`No config found (${pluginFileName}${FILE_EXTENSIONS.PLUGIN_CONFIG})!`));
        }

        return Object.prototype.hasOwnProperty.call(jsonConfig, key) ? (jsonConfig[key] ?? null) : null;
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.GET_SETTINGS, (event, pluginFileName) => {
        assertTrustedIpcSender(event, readSenderOpts, ENHANCED_PLUGINS_API.GET_SETTINGS);
        const configPath = resolvePluginConfigPath(pluginFileName);
        if (!configPath) {
            logger.warn(`Rejected invalid plugin settings request for: ${String(pluginFileName)}`);
            return Promise.reject(new Error("Invalid plugin file name."));
        }
        const jsonConfig = readCachedConfig(pluginFileName, configPath);
        if (!jsonConfig) {
            logger.warn(`No config found for plugin ${pluginFileName}`);
            writeFileSync(configPath, JSON.stringify({}));
            pluginConfigCache.set(pluginFileName, {});
            return Promise.reject(new Error(`No config found (${pluginFileName}${FILE_EXTENSIONS.PLUGIN_CONFIG})!`));
        }

        return jsonConfig ?? {};
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.SAVE_SETTING, (event, pluginFileName, key, value) => {
        assertTrustedIpcSender(event, writeSenderOpts, ENHANCED_PLUGINS_API.SAVE_SETTING);
        const configPath = resolvePluginConfigPath(pluginFileName);
        if (!configPath || typeof key !== 'string' || !key || FORBIDDEN_SETTING_KEYS.has(key)) {
            logger.warn(`Rejected invalid saveSetting request for: ${String(pluginFileName)}`);
            return false;
        }

        const current = readCachedConfig(pluginFileName, configPath);
        if (!current) {
            logger.info(`No config found for plugin ${pluginFileName}. Creating new config file with setting ${key}.`);
        }
        const updated = { ...(current || {}), [key]: value };

        writeFileSync(configPath, JSON.stringify(updated, null, 2));
        pluginConfigCache.set(pluginFileName, updated);

        const channel = `${ENHANCED_PLUGINS_API.ON_SETTINGS_SAVED}:${pluginFileName}`;
        event.sender.send(channel, updated);

        return true;
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.REGISTER_SETTINGS, (event, pluginFileName, pluginSchema) => {
        assertTrustedIpcSender(event, readSenderOpts, ENHANCED_PLUGINS_API.REGISTER_SETTINGS);
        const pluginPath = resolvePluginScriptPath(pluginFileName);
        const configPath = resolvePluginConfigPath(pluginFileName);
        if (!pluginPath || !configPath || !Array.isArray(pluginSchema)) {
            logger.error("Invalid plugin options schema or plugin name received.");
            return Promise.reject(new Error("Invalid plugin options schema. Ensure it follows the correct structure."));
        }

        if (!existsSync(pluginPath)) {
            logger.error(`Plugin file not found for registering options: ${pluginFileName}${FILE_EXTENSIONS.PLUGIN}`);
            return Promise.reject(new Error("Plugin file not found."));
        }

        if (!existsSync(configPath)) {
            logger.info(`No config found for plugin ${pluginFileName}. Creating new config file.`);
            writeFileSync(configPath, JSON.stringify({}));
            pluginConfigCache.set(pluginFileName, {});
        }
        
        if (registeredPluginSchemas.has(pluginFileName)) {
            return Promise.reject(`Plugin ${pluginFileName} already has a settings schema registered!`);
        }

        registeredPluginSchemas.set(pluginFileName, pluginSchema);
        logger.info(`Registered ${pluginSchema.length} options for plugin ${pluginFileName}`);
        
        return true;
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.CLEAR_REGISTERED_SETTINGS, (event, pluginFileName) => {
        assertTrustedIpcSender(event, writeSenderOpts, ENHANCED_PLUGINS_API.CLEAR_REGISTERED_SETTINGS);
        if (!isSafeFilename(pluginFileName)) return false;
        return registeredPluginSchemas.delete(pluginFileName);
    });

    ipcMain.handle(ENHANCED_PLUGINS_API.GET_REGISTERED_SETTINGS, (event, pluginFileName) => {
        assertTrustedIpcSender(event, readSenderOpts, ENHANCED_PLUGINS_API.GET_REGISTERED_SETTINGS);
        if (!isSafeFilename(pluginFileName)) {
            logger.error("Invalid plugin file name received for getting options.");
            return Promise.reject("Invalid plugin file name.");
        }
        
        return registeredPluginSchemas.get(pluginFileName) || null;
    });
}