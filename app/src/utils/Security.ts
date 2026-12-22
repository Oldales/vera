import { existsSync, lstatSync, realpathSync } from "fs";
import { basename, isAbsolute, resolve, sep, win32 } from "path";
import {
    CONTROL_CHARS_RE,
    escapeHtml,
    isSafeFilename as isSafeFilenameBase,
    isSafeHttpUrl,
    isSafeMediaUrl,
    sanitizeDomId,
    sanitizeHttpsUrl,
    urlForLog,
} from "./WebSecurity";

export { escapeHtml, isSafeHttpUrl, isSafeMediaUrl, sanitizeDomId, sanitizeHttpsUrl, urlForLog };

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
    // Block Windows network shares. Windows takes either slash in either place: \\server\share, //server/share,
    // /\server\share, \/server/share, and \\?\UNC\server\share
    if (/^[\\/]{2}/.test(trimmed)) return false;
    if (/^[\\/]{2}[?.][\\/]UNC[\\/]/i.test(trimmed)) return false;
    return isAbsolute(trimmed);
}

/**
 * The full path of one of Windows' own programs. By bare name, Windows looks in the folder Vera was started from
 * first (often Downloads), where anyone could have left a file of that name.
 */
export function windowsSystemTool(name: string): string {
    return win32.join(process.env.SystemRoot || "C:\\Windows", "System32", name);
}

/** How an archive's listing says what kind of file each entry is */
export interface ArchiveListing {
    /** "tar": the lines of `tar -tvf`; "zip": the lines of `unzip -Z` */
    format: "tar" | "zip";
    lines: string[];
}

const TAR_LINE_RE = /^[-A-Za-z?][-rwxsStT]{9}[+.@]?\s/;
const ZIP_LINE_RE = /^[-A-Za-z?][-rwxsStTad]{6,9}\s/;

/** Validate every entry in a tar/zip listing: only plain files and folders, never a link, device or pipe. */
function validateArchiveTypes({ format, lines }: ArchiveListing, expected: number): void {
    let seen = 0;
    for (const raw of lines) {
        const line = raw.replace(/\r$/, "");
        if (!line.trim()) continue;
        if (format === "zip") {
            // unzip -Z has a heading and a total around the entries
            if (/^Archive: |^Zip file size: |^\d+ files?, /.test(line)) continue;
            if (!ZIP_LINE_RE.test(line)) throw new Error(`Unsafe archive entry (unreadable listing): ${line}`);
        } else if (!TAR_LINE_RE.test(line)) {
            throw new Error(`Unsafe archive entry (unreadable listing): ${line}`);
        }
        seen++;
        // "-" is a file and "d" a folder; l, h, b, c, p, s and anything unknown are refused
        if (line[0] !== "-" && line[0] !== "d") throw new Error(`Unsafe archive entry (not a plain file or folder): ${line}`);
        if (/ link to | -> /.test(line)) throw new Error(`Unsafe archive entry (link): ${line}`);
    }
    if (seen !== expected) throw new Error(`Unsafe archive (${expected} names but ${seen} entries listed)`);
}

/**
 * Validate every member path in a tar/zip listing against zip-slip / tar-slip traversal, and with `listing`
 * the kind of every entry too: a link inside an archive can point a later entry anywhere.
 */
export function validateArchiveEntries(entries: string[], listing?: ArchiveListing): void {
    if (listing) validateArchiveTypes(listing, entries.filter((entry) => entry.replace(/\r$/, "")).length);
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
