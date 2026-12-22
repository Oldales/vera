import { app, type BrowserWindow, ipcMain } from 'electron';
import { readFileSync, existsSync, writeFileSync } from 'fs';
import { join } from 'path';
import { getLogger } from '../utils/logger';
import { IPC_CHANNELS } from '../constants';
import { Renderer, VALID_RENDERERS } from "../interfaces/RendererTypes";
import { assertTrustedIpcSender } from '../utils/IpcSender';

const logger = getLogger("GPUController");

export const gpuController = {
    setup: (userDataPath: string) => {
        // A second disable-features replaces the first one: keep what main.ts already turned off
        const disabledFeatures = app.commandLine.getSwitchValue('disable-features').split(',').filter(Boolean);
        app.commandLine.appendSwitch('disable-features', [...disabledFeatures, 'UseChromeOSDirectVideoDecoder'].join(','));

        let enabledFeatures = [
            'PlatformHEVCDecoderSupport',
            'AudioVideoTracks'
        ];

        const bootConfigPath = join(userDataPath, 'boot-config.json');
        let userRenderer: string = 'auto';  // 'auto', 'd3d11', 'd3d9', 'gl', 'vulkan', 'software'

        if (existsSync(bootConfigPath)) {
            try {
                const config = JSON.parse(readFileSync(bootConfigPath, 'utf-8'));
                // (it goes into a Chromium switch: only the renderers Vera offers)
                if (VALID_RENDERERS.includes(config?.renderer)) userRenderer = config.renderer;
                else if (config?.renderer) logger.warn(`Invalid renderer '${config.renderer}' in the boot config. Using auto.`);
            } catch (e) {
                logger.error("Failed to read boot config.");
            }
        }

        if (userRenderer === 'software') {
            logger.warn("User forced Software Rendering.");
            app.disableHardwareAcceleration();
            return;
        } else if(process.platform !== "darwin") { 
            // if not using software rendering and not on macOS, enable GPU related features
            logger.info("Enabling GPU features");
            enabledFeatures.push("AcceleratedVideoEncoder");
            app.commandLine.appendSwitch('ignore-gpu-blocklist');
            app.commandLine.appendSwitch('enable-zero-copy');
            app.commandLine.appendSwitch('enable-gpu-rasterization');
            app.commandLine.appendSwitch('enable-accelerated-video-decode');
        }

        if (process.platform === 'darwin') {
            // logger.info('Running on macOS, forcing Metal');
            // app.commandLine.appendSwitch('use-angle', 'metal');
            enabledFeatures.push("VideoToolboxVideoDecoder");
        } else if (process.platform === 'win32') {
            const renderer = userRenderer === 'auto' ? 'd3d11' : userRenderer;
            logger.info(`Running on Windows, using ${renderer}`);

            app.commandLine.appendSwitch('use-angle', renderer);
            app.commandLine.appendSwitch('enable-gpu-rasterization');
            app.commandLine.appendSwitch('use-gl', 'angle');

            if (userRenderer === 'd3d11' || userRenderer === 'auto') enabledFeatures.push('D3D11VideoDecoder');
        } else {
            const renderer = userRenderer === 'auto' ? 'gl' : userRenderer;
            logger.info(`Running on Linux, using ${renderer}`);

            app.commandLine.appendSwitch('use-angle', renderer);
            app.commandLine.appendSwitch('enable-gpu-rasterization');

            if (renderer === 'vulkan') {
                enabledFeatures.push(
                    'Vulkan',
                    'VaapiVideoDecoder',
                    'VaapiIgnoreDriverChecks',
                    'CanvasOopRasterization'
                );
            } else {
                enabledFeatures.push(
                    'VaapiVideoDecoder',
                    'VaapiVideoDecodeLinuxGL',
                    'CanvasOopRasterization'
                );
            }
        }

        app.commandLine.appendSwitch('enable-features', enabledFeatures.join(','));

        logger.info(`GPU setup complete. Renderer set to: ${userRenderer}, Hardware Acceleration: ${app.isHardwareAccelerationEnabled() ? 'Enabled' : 'Disabled'}, Features: ${enabledFeatures.join(', ')}`);
    },

    initIPC: (
        userDataPath: string,
        getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null,
    ) => {
        const bootConfigPath = join(userDataPath, 'boot-config.json');
        const senderOpts = { getMainWindow, allowMini: false };

        ipcMain.handle(IPC_CHANNELS.SET_GPU_RENDERER, (event, selectedRenderer: unknown): boolean => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.SET_GPU_RENDERER);
            if (!VALID_RENDERERS.includes(selectedRenderer as Renderer)) {
                logger.warn(`Refused an unknown GPU renderer: ${String(selectedRenderer).slice(0, 40)}`);
                return false;
            }
            let config: { renderer: string } = { renderer: 'auto' };

            if (existsSync(bootConfigPath)) {
                try {
                    const existingConfig = JSON.parse(readFileSync(bootConfigPath, 'utf-8'));
                    config = { ...config, ...existingConfig };
                } catch (e) {
                    logger.error("Failed to parse existing boot config during update.");
                }
            }

            config.renderer = selectedRenderer as Renderer;
            writeFileSync(bootConfigPath, JSON.stringify(config, null, 2));
            
            logger.info(`User updated GPU renderer to: ${selectedRenderer}. Requires restart.`);
            return true;
        });

        ipcMain.handle(IPC_CHANNELS.GET_GPU_RENDERER, (event): Renderer => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.GET_GPU_RENDERER);
            if (!existsSync(bootConfigPath)) {
                writeFileSync(bootConfigPath, JSON.stringify({ renderer: "auto" }, null, 2));
                return "auto";
            }

            try {
                const rawData = readFileSync(bootConfigPath, 'utf-8');
                const configFile = JSON.parse(rawData);
                const savedRenderer = configFile?.renderer;

                if (VALID_RENDERERS.includes(savedRenderer as Renderer)) {
                    return savedRenderer as Renderer;
                } else {
                    logger.warn(`Invalid renderer '${savedRenderer}' found in config. Defaulting to auto.`);
                    return "auto";
                }
            } catch (error) {
                logger.error(`Failed to read/parse boot config: ${(error as Error).message}`);
                return "auto"; 
            }
        });
    }
}