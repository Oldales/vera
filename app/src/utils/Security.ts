import { basename, isAbsolute, resolve, sep } from "path";

const HTML_ESCAPE_MAP: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
};

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/** Escape untrusted text for safe insertion into HTML text nodes and quoted attributes. */
export function escapeHtml(value: unknown): string {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] ?? ch);
}

/** Validate and normalize an HTTPS-only URL. Rejects control characters and non-https schemes. */
export function sanitizeHttpsUrl(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:") return null;
        return parsed.toString();
    } catch {
        return null;
    }
}

/** Validate an HTTP or HTTPS URL (rejecting control characters, leading dashes, and other schemes). */
export function isSafeHttpUrl(raw: unknown): raw is string {
    if (typeof raw !== "string") return false;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("-") || CONTROL_CHARS_RE.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
        return false;
    }
}

/** Validate an HTTP, HTTPS, or file URL (for mpv media/subtitle/audio commands). */
export function isSafeMediaUrl(raw: unknown): raw is string {
    if (typeof raw !== "string") return false;
    if (!raw || raw.startsWith("-") || CONTROL_CHARS_RE.test(raw)) return false;
    try {
        const parsed = new URL(raw);
        return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "file:";
    } catch {
        return false;
    }
}

/** Strict single-segment filename validator (no slashes, "..", NUL, control chars, or drive letters). */
export function isSafeFilename(name: unknown): name is string {
    if (typeof name !== "string") return false;
    if (!name || name.length > 255) return false;
    if (name === "." || name === "..") return false;
    if (CONTROL_CHARS_RE.test(name)) return false;
    if (/[\\/:\0]/.test(name) || name.includes("..")) return false;
    return basename(name) === name;
}

/** Resolve a filename strictly within baseDir, preventing path traversal. */
export function resolveContainedPath(baseDir: string, fileName: unknown): string | null {
    if (!isSafeFilename(fileName)) return null;
    const root = resolve(baseDir);
    const target = resolve(root, fileName);
    const prefix = root.endsWith(sep) ? root : root + sep;
    if (!target.startsWith(prefix)) return null;
    if (basename(target) !== fileName) return null;
    return target;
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

/** Sanitize a string for safe use as a DOM element ID suffix. */
export function sanitizeDomId(raw: unknown): string {
    const cleaned = String(raw ?? "").replace(/[^a-zA-Z0-9_-]/g, "_");
    return cleaned || "id";
}
