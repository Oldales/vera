import { existsSync, lstatSync, realpathSync } from "fs";
import { basename, isAbsolute, resolve, sep } from "path";
import {
    CONTROL_CHARS_RE,
    escapeHtml,
    isSafeFilename as isSafeFilenameBase,
    isSafeHttpUrl,
    isSafeMediaUrl,
    sanitizeDomId,
    sanitizeHttpsUrl,
} from "./WebSecurity";

export { escapeHtml, isSafeHttpUrl, isSafeMediaUrl, sanitizeDomId, sanitizeHttpsUrl };

/** Strict single-segment filename validator (no slashes, "..", NUL, control chars, or drive letters). */
export function isSafeFilename(name: unknown): name is string {
    return isSafeFilenameBase(name) && basename(name) === name;
}

/** Resolve a filename strictly within baseDir, preventing path traversal and symlink escapes. */
export function resolveContainedPath(baseDir: string, fileName: unknown): string | null {
    if (!isSafeFilename(fileName)) return null;
    const root = resolve(baseDir);
    const target = resolve(root, fileName);
    const prefix = root.endsWith(sep) ? root : root + sep;
    if (!target.startsWith(prefix)) return null;
    if (basename(target) !== fileName) return null;

    let realRoot = root;
    if (existsSync(root)) {
        try {
            realRoot = realpathSync(root);
        } catch {
            return null;
        }
    }
    const realPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;

    try {
        lstatSync(target);
    } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
            return target;
        }
        return null;
    }

    try {
        const realTarget = realpathSync(target);
        if (!realTarget.startsWith(realPrefix)) return null;
        return target;
    } catch {
        // Dangling symlink or inaccessible realpath: refuse to follow it.
        return null;
    }
}

/** Check whether a local filesystem path is absolute and not a UNC / network share path. */
export function isSafeLocalPath(raw: unknown): raw is string {
    if (typeof raw !== "string") return false;
    const trimmed = raw.trim();
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return false;
    // Block Windows UNC shares (\\server\share, //server/share, \\?\UNC\...)
    if (/^(\\\\|\/\/)/.test(trimmed)) return false;
    if (/^\\\\\?\\UNC\\/i.test(trimmed)) return false;
    return isAbsolute(trimmed);
}

/** Validate every member path in a tar/zip listing against zip-slip / tar-slip traversal. */
export function validateArchiveEntries(entries: string[]): void {
    for (const rawEntry of entries) {
        const entry = rawEntry.replace(/\r$/, "");
        if (!entry) continue;
        if (CONTROL_CHARS_RE.test(entry) || entry.includes("\0")) {
            throw new Error(`Unsafe archive entry (control character): ${entry}`);
        }
        if (entry.startsWith("/") || entry.startsWith("\\") || /^[a-zA-Z]:/.test(entry)) {
            throw new Error(`Unsafe archive entry (absolute path): ${entry}`);
        }
        const parts = entry.split(/[\\/]/);
        if (parts.some((segment) => segment === "..")) {
            throw new Error(`Unsafe archive entry (path traversal): ${entry}`);
        }
    }
}
