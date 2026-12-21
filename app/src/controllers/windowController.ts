import { type BrowserWindow, ipcMain, screen, type Rectangle } from 'electron';
import { IPC_CHANNELS } from "../constants";
import { mainWindow } from '../main';
import { isFullScreen, isMaximized, maximize, unmaximize } from '../core/Maximize';
import { assertTrustedIpcSender, isTrustedIpcSender } from '../utils/IpcSender';
import logger from '../utils/logger';

const isWindows = process.platform === 'win32';

// the smallest the edges can make the window
const MIN_WIDTH = 760;
const MIN_HEIGHT = 480;

export function setupWindowControls(
    nativeResizeEnabled = true,
    getMainWindow: () => BrowserWindow | null = () => mainWindow,
) {
    const senderOpts = { getMainWindow, allowMini: false };
    const activeWindow = (): BrowserWindow | null => {
        const win = getMainWindow();
        return win && !win.isDestroyed() ? win : null;
    };

    ipcMain.on(IPC_CHANNELS.MINIMIZE_WINDOW, (event) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.MINIMIZE_WINDOW}.`);
            return;
        }
        activeWindow()?.minimize();
    });
    
    ipcMain.on(IPC_CHANNELS.MAXIMIZE_WINDOW, (event) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.MAXIMIZE_WINDOW}.`);
            return;
        }
        const win = activeWindow();
        if (win) {
            if (isMaximized(win)) {
                unmaximize(win);
            } else {
                maximize(win);
            }
        }
    });

    ipcMain.handle(IPC_CHANNELS.IS_MAXIMIZED, (event) => {
        assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.IS_MAXIMIZED);
        const win = activeWindow();
        return win ? isMaximized(win) : false;
    });
    
    ipcMain.on(IPC_CHANNELS.CLOSE_WINDOW, (event) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.CLOSE_WINDOW}.`);
            return;
        }
        activeWindow()?.close();
    });

    const initialWin = activeWindow();
    initialWin?.on('maximize', () => {
        const win = activeWindow();
        if (isWindows) win?.setResizable(false);
        win?.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZED, true);
    });

    initialWin?.on('unmaximize', () => {
        const win = activeWindow();
        if (isWindows) win?.setResizable(nativeResizeEnabled);
        win?.webContents.send(IPC_CHANNELS.WINDOW_MAXIMIZED, false);
    });

    initialWin?.on('enter-full-screen', () => {
        const win = activeWindow();
        if (isWindows) win?.setResizable(false); 
        win?.webContents.send(IPC_CHANNELS.FULLSCREEN_CHANGED, true);
    });

    initialWin?.on('leave-full-screen', () => {
        const win = activeWindow();
        if (isWindows && win && !isMaximized(win)) {
            win.setResizable(nativeResizeEnabled);
        }
        
        win?.webContents.send(IPC_CHANNELS.FULLSCREEN_CHANGED, false);
    });

    // Moving the window by an empty part of a top bar (preload/ui/titleBar.ts). Positions are
    // worked out from where the drag started, with the size held: moving step by step grew the
    // window a little each time on Windows with display scaling
    let drag: { x: number; y: number; bounds: Rectangle; restoring: boolean } | null = null;
    ipcMain.on(IPC_CHANNELS.WINDOW_DRAG, (event, phase: string, x: number, y: number) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.WINDOW_DRAG}.`);
            return;
        }
        const win = activeWindow();
        if (!win || isFullScreen(win)) return;
        if (phase === "start") {
            drag = { x, y, bounds: win.getBounds(), restoring: isMaximized(win) };
            return;
        }
        if (phase === "end" || !drag) { drag = null; return; }
        if (drag.restoring) {
            // like Windows: a maximized window pulled down comes back to its normal size, under the pointer
            if (Math.abs(x - drag.x) + Math.abs(y - drag.y) < 8) return;
            const across = (drag.x - drag.bounds.x) / drag.bounds.width;
            unmaximize(win);
            const normal = win.getBounds();
            drag.bounds = { ...normal, x: Math.round(x - normal.width * across), y: drag.bounds.y };
            drag.x = x;
            drag.y = y;
            drag.restoring = false;
        }
        win.setBounds({ ...drag.bounds, x: Math.round(drag.bounds.x + x - drag.x), y: Math.round(drag.bounds.y + y - drag.y) });
    });

    // Resizing from the edges and corners. The window follows the cursor itself (polled here), so a
    // fast pull that leaves the window before the page hears of it still resizes all the way
    let resize: { x: number; y: number; bounds: Rectangle; edge: string; timer: NodeJS.Timeout } | null = null;
    const stopResize = () => { if (resize) clearInterval(resize.timer); resize = null; };
    const follow = () => {
        const win = activeWindow();
        if (!resize || !win) return stopResize();
        const { x, y } = screen.getCursorScreenPoint();
        const b = resize.bounds, edge = resize.edge;
        // A non-resizable Windows window reports its current size as its minimum. That is a
        // native constraint, not our custom edges' minimum: otherwise they can never shrink it.
        const [minW, minH] = nativeResizeEnabled ? win.getMinimumSize().map((v) => v || 0) : [0, 0];
        const dx = x - resize.x;
        const dy = y - resize.y;
        let { x: left, y: top, width, height } = b;
        if (edge.includes("e")) width = Math.max(minW, MIN_WIDTH, b.width + dx);
        if (edge.includes("s")) height = Math.max(minH, MIN_HEIGHT, b.height + dy);
        if (edge.includes("w")) { width = Math.max(minW, MIN_WIDTH, b.width - dx); left = b.x + b.width - width; }
        if (edge.includes("n")) { height = Math.max(minH, MIN_HEIGHT, b.height - dy); top = b.y + b.height - height; }
        const next = { x: Math.round(left), y: Math.round(top), width: Math.round(width), height: Math.round(height) };
        const now = win.getBounds();
        if (now.x !== next.x || now.y !== next.y || now.width !== next.width || now.height !== next.height) win.setBounds(next);
    };
    ipcMain.on(IPC_CHANNELS.WINDOW_RESIZE, (event, phase: string, edge: string, x?: number, y?: number) => {
        if (!isTrustedIpcSender(event, senderOpts)) {
            logger.warn(`Untrusted IPC sender on ${IPC_CHANNELS.WINDOW_RESIZE}.`);
            return;
        }
        const win = activeWindow();
        if (!win || isMaximized(win) || isFullScreen(win)) return stopResize();
        if (phase === "start") {
            stopResize();
            const start = typeof x === "number" && Number.isFinite(x) && typeof y === "number" && Number.isFinite(y)
                ? { x, y } : screen.getCursorScreenPoint();
            resize = { ...start, bounds: win.getBounds(), edge, timer: setInterval(follow, 16) };
            return;
        }
        if (phase === "end") { follow(); stopResize(); }
    });
}
