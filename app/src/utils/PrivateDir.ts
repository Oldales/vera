import { app } from "electron";
import { chmodSync, mkdirSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

/** Vera's own folder for player sockets and short-lived files. Only this user can open it, unlike the shared temp folder. */
export function privateDir(): string {
    const dir = join(app.getPath("userData"), "ipc");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700); // (it may have been there already)
    return dir;
}

// A socket's path has room for about 104 characters (macOS) or 108 (Linux)
const MAX_SOCKET_PATH = 100;

/** Where an mpv started by Vera listens: whoever can open this controls that mpv */
export function mpvSocketPath(name: string): string {
    if (process.platform === "win32") return `\\\\.\\pipe\\${name}`;
    const path = join(privateDir(), `${name}.sock`);
    if (Buffer.byteLength(path) <= MAX_SOCKET_PATH) return path;
    // a very long user folder: a new folder only this user can open (mkdtemp makes it 0700)
    return join(mkdtempSync(join(tmpdir(), "vera-")), "mpv.sock");
}
