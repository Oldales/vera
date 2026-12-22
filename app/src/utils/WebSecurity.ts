const HTML_ESCAPE_MAP: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
};

export const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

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

/** The four numbers of an IPv4 address as URL writes it, or null */
function ipv4Bytes(host: string): number[] | null {
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
    const bytes = host.split(".").map(Number);
    return bytes.every((b) => b <= 255) ? bytes : null;
}

/** The eight groups of an IPv6 address (no brackets), or null */
function ipv6Groups(host: string): number[] | null {
    if (!/^[0-9a-f:]+$/i.test(host) || !host.includes(":")) return null;
    const halves = host.split("::");
    if (halves.length > 2) return null;
    const [head, tail] = [halves[0], halves[1] ?? ""].map((half) => (half ? half.split(":") : []));
    const gap = 8 - head.length - tail.length;
    if (halves.length === 2 ? gap < 1 : gap !== 0) return null;
    const groups = [...head, ...Array<string>(gap).fill("0"), ...tail];
    return groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g)) ? groups.map((g) => parseInt(g, 16)) : null;
}

/** The IPv4 address inside an IPv6 one that only stands for it (::ffff:a.b.c.d, ::a.b.c.d, NAT64, 6to4) */
function embeddedIpv4(g: number[]): number[] | null {
    const bytes = (high: number, low: number) => [high >> 8, high & 255, low >> 8, low & 255];
    const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
    if (zeros(0, 5) && (g[5] === 0xffff || g[5] === 0) && (g[6] || g[7] > 1)) return bytes(g[6], g[7]);
    if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return bytes(g[6], g[7]);
    if (g[0] === 0x2002) return bytes(g[1], g[2]);
    return null;
}

/** A host name or address as one form: no brackets, no dot at the end, IPv6 in whatever way URL writes it */
function plainHost(hostname: string): string {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!host.includes(":")) return host;
    try {
        // (an address from DNS can be written ::ffff:1.2.3.4; URL turns that into groups)
        return new URL(`http://[${host}]/`).hostname.replace(/^\[|\]$/g, "");
    } catch {
        return host;
    }
}

/** Link-local addresses and the names cloud providers answer at with a machine's own keys (169.254.169.254) */
export function isMetadataHost(hostname: string): boolean {
    const host = plainHost(hostname);
    if (host === "metadata" || host === "metadata.google.internal") return true;
    const groups = ipv6Groups(host);
    const v4 = groups ? embeddedIpv4(groups) : ipv4Bytes(host);
    if (v4) return v4[0] === 169 && v4[1] === 254;
    if (!groups) return false;
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    return groups[0] === 0xfd00 && groups[1] === 0xec2 && groups[7] === 0x254; // AWS: fd00:ec2::254
}

/** This computer, the home network, or any other address that isn't out on the internet */
export function isPrivateHost(hostname: string): boolean {
    const host = plainHost(hostname);
    if (!host || isMetadataHost(host)) return true;
    const groups = ipv6Groups(host);
    const v4 = groups ? embeddedIpv4(groups) : ipv4Bytes(host);
    if (v4) {
        const [a, b] = v4;
        return a === 0 || a === 10 || a === 127 || a >= 224
            || (a === 100 && b >= 64 && b <= 127)
            || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168);
    }
    if (groups) {
        if (groups.slice(0, 7).every((g) => g === 0) && groups[7] <= 1) return true; // :: and ::1
        return (groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xffc0) === 0xfec0 || groups[0] >= 0xff00;
    }
    // names only a home network answers to
    return !host.includes(".") || /\.(?:localhost|local|lan|internal|home\.arpa)$/.test(host);
}

/**
 * Validate a link mpv may open (media, subtitle and audio commands): HTTP or HTTPS, this computer and the home
 * network included, as the streaming server, downloads and local addons live there. No file links: downloads
 * play over 127.0.0.1. mpv reads the text as written, so a link it could split differently from URL is refused.
 */
export function isSafeMediaUrl(raw: unknown): raw is string {
    if (typeof raw !== "string") return false;
    if (!raw || raw.startsWith("-") || CONTROL_CHARS_RE.test(raw)) return false;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        if (!/^https?:\/\/[^/\\?#]+(?:[/?#]|$)/i.test(raw)) return false;
        return !isMetadataHost(parsed.hostname);
    } catch {
        return false;
    }
}

/** What a log may say about a stream link: its scheme and host. The rest can carry a debrid key or a login. */
export function urlForLog(raw: unknown): string {
    try {
        const parsed = new URL(String(raw));
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return "(not a link)";
    }
}

/** Strict single-segment filename validator (no slashes, "..", NUL, control chars, or drive letters). */
export function isSafeFilename(name: unknown): name is string {
    if (typeof name !== "string") return false;
    if (!name || name.length > 255) return false;
    if (name === "." || name === "..") return false;
    if (CONTROL_CHARS_RE.test(name)) return false;
    if (/[\\/:\0]/.test(name) || name.includes("..")) return false;
    return true;
}

/** Sanitize a string for safe use as a DOM element ID suffix. */
export function sanitizeDomId(raw: unknown): string {
    const cleaned = String(raw ?? "").replace(/[^a-zA-Z0-9_-]/g, "_");
    return cleaned || "id";
}
