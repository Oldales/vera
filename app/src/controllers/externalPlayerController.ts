import * as net from 'net';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { spawn, type ChildProcess } from 'child_process';
import { randomBytes } from 'crypto';
import { getLogger } from '../utils/logger';
import { mpvSocketPath } from '../utils/PrivateDir';
import { isSafeHttpUrl, isSafeLocalPath, urlForLog } from '../utils/Security';
import { assertTrustedIpcSender } from '../utils/IpcSender';
import { IPC_CHANNELS } from '../constants';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { homedir } from 'os';
import { join } from 'path';
import { VALID_EXTERNAL_PLAYERS, type ExternalPlayer, type ExternalPlayerOptions, type ExternalPlayerStatus } from '../interfaces/ExternalPlayerTypes';

const logger = getLogger("ExternalPlayerController");

// A fresh pipe (Windows) or socket (Linux, Mac) for each mpv launch, so dx.bi never talks to another mpv window
function newMpvSocket(): string {
    return mpvSocketPath(`dxbi-mpv-${randomBytes(6).toString('hex')}`);
}
// A free port picked for each launch (9090 is often another program's), and VLC is kept from handing
// the link to a VLC already open, which has no web remote: dx.bi then never heard where you were
let vlcHttpPort = 9090;

function freePort(): Promise<number> {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(9090));
        server.listen(0, VLC_HTTP_HOST, () => {
            const address = server.address();
            const port = typeof address === 'object' && address ? address.port : 9090;
            server.close(() => resolve(port));
        });
    });
}
// VLC's web remote can browse files: a fresh password each launch, and only reachable from this computer
const VLC_HTTP_HOST = '127.0.0.1';
let vlcHttpPassword = '';
// Where the player is gets asked this often: closing the player loses at most this much
const POLL_EVERY_MS = 1000;
// When dx.bi closes while a player is open, the page gets this long to save the place first
const SAVE_ON_CLOSE_MS = 1500;

// Common install paths per platform
const PLAYER_PATHS: Record<string, Record<string, string[]>> = {
    win32: {
        vlc: ['C:\\Program Files\\VideoLAN\\VLC\\vlc.exe', 'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe'],
        mpv: ['C:\\Program Files\\mpv\\mpv.exe', 'C:\\Program Files (x86)\\mpv\\mpv.exe'],
    },
    darwin: {
        vlc: ['/Applications/VLC.app/Contents/MacOS/VLC'],
        mpv: ['/usr/local/bin/mpv', '/opt/homebrew/bin/mpv'],
        iina: ['/Applications/IINA.app', join(homedir(), 'Applications/IINA.app')],
    },
    linux: {
        vlc: ['/usr/bin/vlc'],
        mpv: ['/usr/bin/mpv'],
    },
};

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let activeChild: ChildProcess | null = null;
// The page keeps the progress of this launch (it asked to), and the window it's in
let trackedWindow: BrowserWindow | null = null;
const closeWatched = new WeakSet<BrowserWindow>();

// Stream links come from addons: only real http/https web links, never file: or leading '-' flags
function isPlayableUrl(streamUrl: unknown): streamUrl is string {
    return isSafeHttpUrl(streamUrl);
}

interface CustomPlayerPaths {
    vlc?: string;
    mpv?: string;
}

function customPathsFile(): string {
    return join(app.getPath('userData'), 'external-player-paths.json');
}

function isValidPlayerExecutable(candidate: unknown): candidate is string {
    if (!isSafeLocalPath(candidate)) return false;
    try {
        return existsSync(candidate) && statSync(candidate).isFile();
    } catch {
        return false;
    }
}

function readCustomPaths(): CustomPlayerPaths {
    try {
        const file = customPathsFile();
        if (!existsSync(file)) return {};
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object') return {};
        const out: CustomPlayerPaths = {};
        if (isValidPlayerExecutable(parsed.vlc)) out.vlc = parsed.vlc.trim();
        if (isValidPlayerExecutable(parsed.mpv)) out.mpv = parsed.mpv.trim();
        return out;
    } catch {
        return {};
    }
}

function saveCustomPaths(paths: CustomPlayerPaths): void {
    const clean: CustomPlayerPaths = {};
    if (isValidPlayerExecutable(paths.vlc)) clean.vlc = paths.vlc.trim();
    if (isValidPlayerExecutable(paths.mpv)) clean.mpv = paths.mpv.trim();
    writeFileSync(customPathsFile(), JSON.stringify(clean, null, 2), 'utf8');
}

function findPlayerPath(player: 'vlc' | 'mpv' | 'iina'): string | null {
    const paths = PLAYER_PATHS[process.platform]?.[player] ?? [];
    return paths.find(p => existsSync(p)) ?? null;
}

function resolveVerifiedPlayerPath(player: 'vlc' | 'mpv'): string | null {
    const custom = readCustomPaths()[player];
    if (custom && isValidPlayerExecutable(custom)) return custom;
    const detected = findPlayerPath(player);
    if (detected && isValidPlayerExecutable(detected)) return detected;
    return null;
}

// Only a start time and a title come from the page: anything else is dropped
function cleanOptions(options: unknown): ExternalPlayerOptions {
    const o = (options && typeof options === 'object' ? options : {}) as Record<string, unknown>;
    const start = typeof o.startSeconds === 'number' && Number.isFinite(o.startSeconds) && o.startSeconds > 0 ? Math.floor(o.startSeconds) : undefined;
    const title = typeof o.title === 'string' ? o.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) || undefined : undefined;
    return { startSeconds: start, title, track: o.track === true };
}

async function getMpvStatus(socketPath: string): Promise<ExternalPlayerStatus | null> {
    return new Promise((resolve) => {
        const socket = net.createConnection(socketPath);
        const props = ['time-pos', 'pause', 'duration'];
        const values: Record<number, unknown> = {};
        let answered = 0;
        let resolved = false;
        let buffer = '';

        const done = (val: ExternalPlayerStatus | null) => {
            if (!resolved) { resolved = true; resolve(val); socket.destroy(); }
        };

        socket.on('connect', () => props.forEach((p, i) => socket.write(JSON.stringify({ command: ['get_property', p], request_id: i + 1 }) + '\n')));
        socket.on('data', (data) => {
            buffer += data.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    const res = JSON.parse(line);
                    if (typeof res.request_id !== 'number' || res.request_id < 1 || res.request_id > props.length) continue;
                    // before the video loads mpv answers "property unavailable"
                    values[res.request_id] = res.error === 'success' ? res.data : null;
                    answered++;
                } catch { /* ignore */ }
            }
            if (answered < props.length) return;
            const position = values[1], paused = values[2], duration = values[3];
            if (typeof position !== 'number') return done(null);
            done({
                position,
                duration: typeof duration === 'number' && duration > 0 ? duration : 0,
                state: paused === true ? 'paused' : 'playing',
            });
        });
        socket.on('error', () => done(null));
        setTimeout(() => done(null), 1000);
    });
}

async function getVlcStatus(): Promise<ExternalPlayerStatus | null> {
    try {
        const auth = Buffer.from(`:${vlcHttpPassword}`).toString('base64');
        const res = await fetch(`http://${VLC_HTTP_HOST}:${vlcHttpPort}/requests/status.json`, {
            headers: { Authorization: `Basic ${auth}` }
        });
        if (!res.ok) return null;
        const data = await res.json() as any;
        if (data.time == null || data.state == null) return null;
        // VLC says "stopped" between opening the stream and playing it: nothing to report yet
        if (data.state !== 'playing' && data.state !== 'paused') return null;
        return { position: data.time, duration: data.length > 0 ? data.length : 0, state: data.state };
    } catch {
        return null;
    }
}

function startPolling(player: ExternalPlayer, child: ChildProcess, win: BrowserWindow, mpvSocket: string) {
    if (pollTimer) clearTimeout(pollTimer);

    // one question at a time: the next is asked a second after the last answer
    const poll = async () => {
        pollTimer = null;
        if (activeChild !== child || win.isDestroyed()) return;

        const status = player === 'mpv'
            ? await getMpvStatus(mpvSocket)
            : await getVlcStatus();

        if (activeChild !== child || win.isDestroyed()) return;
        // no status: player not ready yet or temporarily unavailable, keep polling
        if (status) win.webContents.send(IPC_CHANNELS.EXTERNAL_PLAYER_POSITION, status);
        pollTimer = setTimeout(poll, POLL_EVERY_MS);
    };
    pollTimer = setTimeout(poll, POLL_EVERY_MS);
}

// Closing dx.bi while a tracked player is open: the page saves the place before the window goes
function saveBeforeClose(win: BrowserWindow) {
    if (closeWatched.has(win)) return;
    closeWatched.add(win);
    let saving = false;
    win.on('close', (e) => {
        if (saving || trackedWindow !== win || !activeChild) return;
        e.preventDefault();
        saving = true;
        trackedWindow = null;
        win.webContents.send(IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED);
        setTimeout(() => { if (!win.isDestroyed()) win.close(); }, SAVE_ON_CLOSE_MS);
    });
}

export const externalPlayerController = {
    initIPC: (getMainWindow: () => Pick<BrowserWindow, "isDestroyed" | "webContents"> | null) => {
        const senderOpts = { getMainWindow, allowMini: false };
        ipcMain.handle(IPC_CHANNELS.LAUNCH_EXTERNAL_PLAYER, async (event, player: unknown, streamUrl: unknown, rawOptions?: unknown) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.LAUNCH_EXTERNAL_PLAYER);
            if (typeof player !== 'string') {
                logger.error('Invalid external player type.');
                return { success: false, error: 'Invalid player.' };
            }

            // IINA on a Mac: its own link, the way Stremio's app opens it
            if (player === 'iina') {
                if (!isPlayableUrl(streamUrl)) return { success: false, error: "This stream link can't be opened in an external player." };
                if (!findPlayerPath('iina')) return { success: false, error: 'IINA not found. Please install it.' };
                await shell.openExternal(`iina://weblink?url=${encodeURIComponent(streamUrl)}`);
                return { success: true, tracked: false };
            }

            if (!VALID_EXTERNAL_PLAYERS.includes(player as ExternalPlayer) || player === 'disabled') {
                logger.error(`Invalid external player: ${player}`);
                return { success: false, error: `Invalid player: ${player}` };
            }

            if (!isPlayableUrl(streamUrl)) {
                logger.error(`Refusing to open a stream that isn't an HTTP/HTTPS link in ${player}.`);
                return { success: false, error: "This stream link can't be opened in an external player." };
            }

            // Never accept or execute a renderer-supplied executable path. Only auto-detected install
            // paths or a main-process path chosen via native file dialog are permitted.
            const playerPath = resolveVerifiedPlayerPath(player as 'vlc' | 'mpv');
            if (!playerPath) {
                logger.error(`${player} not found at any known or configured path.`);
                return { success: false, error: `${player} not found. Please install it or choose its executable in settings.` };
            }

            const options = cleanOptions(rawOptions);
            const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getAllWindows()[0];

            // kill previous player if still running
            if (activeChild) {
                activeChild.kill();
            }
            if (pollTimer) {
                clearTimeout(pollTimer);
                pollTimer = null;
            }

            const mpvSocket = newMpvSocket();
            if (player === 'vlc') {
                vlcHttpPort = await freePort();
                vlcHttpPassword = randomBytes(16).toString('hex');
            }
            const args = player === 'mpv'
                ? [
                    `--input-ipc-server=${mpvSocket}`,
                    ...(options.startSeconds ? [`--start=${options.startSeconds}`] : []),
                    ...(options.title ? [`--force-media-title=${options.title}`] : []),
                    '--',
                    streamUrl,
                ]
                : [
                    '--no-one-instance', '--no-playlist-enqueue',
                    '--extraintf=http', `--http-host=${VLC_HTTP_HOST}`, `--http-password=${vlcHttpPassword}`, `--http-port=${vlcHttpPort}`,
                    // closes at the end like mpv, so the end of the video is the end of watching
                    '--play-and-exit',
                    ...(options.startSeconds ? [`--start-time=${options.startSeconds}`] : []),
                    ...(options.title ? [`--meta-title=${options.title}`] : []),
                    '--',
                    streamUrl,
                ];

            logger.info(`Launching ${player} at ${playerPath} with a stream from ${urlForLog(streamUrl)}`);

            // spawn, not execFile: execFile buffers the player's output and kills it past 1 MB
            const child = spawn(playerPath, args, { stdio: 'ignore' });
            child.on('error', (err) => logger.error(`Failed to launch ${player}: ${err.message}`));
            // (it never started, so it won't tell of an exit either)
            if (child.pid === undefined) {
                activeChild = null;
                trackedWindow = null;
                return { success: false, error: `${player} couldn't be started. Check its path in settings.` };
            }

            activeChild = child;
            trackedWindow = options.track && win ? win : null;
            if (trackedWindow) saveBeforeClose(trackedWindow);

            child.on('exit', () => {
                if (player === 'mpv' && process.platform !== 'win32') rmSync(mpvSocket, { force: true });
                // only handle exit if this is still the active child
                if (activeChild !== child) return;
                activeChild = null;
                trackedWindow = null;
                if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
                if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.EXTERNAL_PLAYER_CLOSED);
            });

            if (win) startPolling(player as ExternalPlayer, child, win, mpvSocket);

            return { success: true, tracked: !!trackedWindow };
        });

        ipcMain.handle(IPC_CHANNELS.GET_EXTERNAL_PLAYER_PATHS, (event) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.GET_EXTERNAL_PLAYER_PATHS);
            return {
                vlc: resolveVerifiedPlayerPath('vlc'),
                mpv: resolveVerifiedPlayerPath('mpv'),
                iina: findPlayerPath('iina'),
                custom: readCustomPaths(),
            };
        });

        ipcMain.handle(IPC_CHANNELS.PICK_EXTERNAL_PLAYER_PATH, async (event, player: unknown) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.PICK_EXTERNAL_PLAYER_PATH);
            if (player !== 'vlc' && player !== 'mpv') {
                return { ok: false, error: 'Invalid player.' };
            }
            const win = BrowserWindow.fromWebContents(event.sender);
            const label = player.toUpperCase();
            const dialogOptions: Electron.OpenDialogOptions = {
                title: `Choose ${label} executable`,
                properties: ['openFile'],
                ...(process.platform === 'win32'
                    ? { filters: [{ name: 'Executables', extensions: ['exe'] }] }
                    : {}),
            };
            const result = win
                ? await dialog.showOpenDialog(win, dialogOptions)
                : await dialog.showOpenDialog(dialogOptions);
            if (result.canceled || !result.filePaths[0]) {
                return { ok: false, canceled: true };
            }
            const picked = result.filePaths[0].trim();
            if (!isValidPlayerExecutable(picked)) {
                return { ok: false, error: 'Selected path must be a valid local executable file.' };
            }
            const current = readCustomPaths();
            current[player] = picked;
            saveCustomPaths(current);
            logger.info(`Configured verified custom ${label} path via dialog: ${picked}`);
            return { ok: true, path: picked };
        });

        ipcMain.handle(IPC_CHANNELS.CLEAR_EXTERNAL_PLAYER_PATH, (event, player: unknown) => {
            assertTrustedIpcSender(event, senderOpts, IPC_CHANNELS.CLEAR_EXTERNAL_PLAYER_PATH);
            if (player !== 'vlc' && player !== 'mpv') {
                return { ok: false };
            }
            const current = readCustomPaths();
            delete current[player];
            saveCustomPaths(current);
            return { ok: true };
        });
    }
};
