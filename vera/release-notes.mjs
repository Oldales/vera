// Vera release notes validator and GitHub release body generator.
//
// Usage:
//   node vera/release-notes.mjs --check <version>   Validate vera/notes/<version>.md
//   node vera/release-notes.mjs --render <version>  Validate and print the full GitHub release body
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const ALLOWED_SECTIONS = [
    "All devices",
    "Android phone and tablet",
    "TV",
    "Windows",
    "iPhone and iPad",
];

const DEVICE_SECTIONS = ALLOWED_SECTIONS.filter((s) => s !== "All devices");

export const STRICT_NOTES_MIN_VERSION = [2, 38, 624];
export const MAX_BULLETS_PER_DEVICE = 6;
export const MAX_TITLE_CHARS = 45;
export const MAX_BODY_CHARS = 180;
export const MAX_CHARS_PER_DEVICE = 700;

const TITLED_BULLET_RE = /^\*\*([^*]+)\*\*\s+—\s+(.+)$/;
const JARGON_PATTERNS = [
    { re: /`[^`]+`/, label: "inline code backticks" },
    { re: /\b[\w-]+\.(?:kt|swift|mjs|js|ts|tsx|css|lean|sql|json)\b/i, label: "source file names" },
    {
        re: /\b(?:keystore|keychain|fail-closed|malformed|ssrf|xss|pbkdf2|sha-?256|checksums?|webview|ipc|csp|cors|redirects?|headers?|sanitiz(?:e|ed|ing)|harden(?:ed|ing)?|torrent server|local server|local file paths?|size cap)\b/i,
        label: "technical or security-plumbing jargon",
    },
];

function parseVersionTuple(text) {
    const m = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(String(text || ""));
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isVersionAtLeast(tuple, minTuple) {
    for (let i = 0; i < 3; i++) {
        if (tuple[i] !== minTuple[i]) return tuple[i] > minTuple[i];
    }
    return true;
}

function shouldEnforceDigestible(sourceLabel, options) {
    if (typeof options?.strict === "boolean") return options.strict;
    const tuple = parseVersionTuple(options?.version) ?? parseVersionTuple(sourceLabel);
    if (!tuple) return true;
    return isVersionAtLeast(tuple, STRICT_NOTES_MIN_VERSION);
}

function plainBulletText(text) {
    return text
        .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .trim();
}

const DOWNLOAD_HELP = [
    "## Which file do I download?",
    "",
    "- Android phones and tablets: Vera-Android-arm64-v8a.apk (most devices), Vera-Android-armeabi-v7a.apk (older 32-bit), or Vera-Android.apk (universal)",
    "- Fire TV, Android TV, Google TV: Vera-TV-arm64-v8a.apk, Vera-TV-armeabi-v7a.apk, or Vera-TV.apk (universal)",
    "- Windows: Vera-Setup-x64.exe (installed copies update themselves). The installer isn't code-signed, so SmartScreen may warn: choose More info, then Run anyway.",
    "- iPhone and iPad: Vera-iOS.ipa. It isn't signed: install it with SideStore, AltStore or Sideloadly, which sign it with your own Apple ID.",
    "",
    "Check a download against SHA256SUMS.txt (`sha256sum -c SHA256SUMS.txt --ignore-missing` on Linux, `shasum -a 256 <file>` on macOS, `Get-FileHash <file>` in PowerShell).",
].join("\n");

export function validateReleaseNotes(markdown, sourceLabel = "release notes", options = {}) {
    if (typeof markdown !== "string" || !markdown.trim()) {
        throw new Error(`${sourceLabel}: release notes are empty.`);
    }

    const strict = shouldEnforceDigestible(sourceLabel, options);
    const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
    let firstNonEmpty = -1;
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim()) {
            firstNonEmpty = i;
            break;
        }
    }
    if (firstNonEmpty < 0 || lines[firstNonEmpty].trim() !== "## What's new") {
        throw new Error(`${sourceLabel}: must start with "## What's new" (line ${firstNonEmpty + 1}).`);
    }

    const seenSections = new Set();
    const sectionBullets = new Map();
    let currentSection = null;
    let currentBullets = 0;
    let totalBullets = 0;
    let inBullet = false;

    for (let i = firstNonEmpty + 1; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        const lineNo = i + 1;

        if (!trimmed) {
            inBullet = false;
            continue;
        }

        if (/^#{1,2}\s+/.test(trimmed)) {
            throw new Error(
                `${sourceLabel}:${lineNo}: unexpected heading "${trimmed}". Put only "## What's new" and device "### ..." sections in the notes file; "## Which file do I download?" is appended automatically.`,
            );
        }

        if (/^#{4,}\s+/.test(trimmed)) {
            throw new Error(`${sourceLabel}:${lineNo}: unsupported heading level "${trimmed}".`);
        }

        const subMatch = /^###\s+(.+)$/.exec(trimmed);
        if (subMatch) {
            if (currentSection !== null && currentBullets === 0) {
                throw new Error(
                    `${sourceLabel}:${lineNo}: section "### ${currentSection}" has no bullets; omit device headings with nothing to say.`,
                );
            }
            const name = subMatch[1].trim();
            if (!ALLOWED_SECTIONS.includes(name)) {
                throw new Error(
                    `${sourceLabel}:${lineNo}: unknown device heading "### ${name}". Allowed headings: ${ALLOWED_SECTIONS.join(", ")}.`,
                );
            }
            if (seenSections.has(name)) {
                throw new Error(`${sourceLabel}:${lineNo}: duplicate section "### ${name}".`);
            }
            seenSections.add(name);
            sectionBullets.set(name, []);
            currentSection = name;
            currentBullets = 0;
            inBullet = false;
            continue;
        }

        if (currentSection === null) {
            throw new Error(
                `${sourceLabel}:${lineNo}: expected a device heading ("### All devices", "### Android phone and tablet", "### TV", "### Windows", or "### iPhone and iPad") before "${trimmed}".`,
            );
        }

        const bulletMatch = /^-\s+(.+)$/.exec(trimmed);
        if (bulletMatch) {
            if (!bulletMatch[1].trim()) {
                throw new Error(`${sourceLabel}:${lineNo}: empty bullet item under "### ${currentSection}".`);
            }
            sectionBullets.get(currentSection).push({ lineNo, text: bulletMatch[1].trim() });
            currentBullets += 1;
            totalBullets += 1;
            inBullet = true;
            continue;
        }

        if (inBullet && /^\s+\S/.test(raw) && !/^\s*[*+-]\s+/.test(raw)) {
            const list = sectionBullets.get(currentSection);
            list[list.length - 1].text += ` ${trimmed}`;
            continue;
        }

        throw new Error(
            `${sourceLabel}:${lineNo}: expected a "- " bullet under "### ${currentSection}", got "${trimmed}".`,
        );
    }

    if (currentSection !== null && currentBullets === 0) {
        throw new Error(
            `${sourceLabel}: section "### ${currentSection}" has no bullets; omit device headings with nothing to say.`,
        );
    }

    if (totalBullets === 0) {
        throw new Error(`${sourceLabel}: must include at least one device section with a "- " bullet.`);
    }

    if (strict) {
        for (const [section, bullets] of sectionBullets.entries()) {
            for (const { lineNo, text } of bullets) {
                const match = TITLED_BULLET_RE.exec(text);
                if (!match) {
                    throw new Error(
                        `${sourceLabel}:${lineNo}: bullet under "### ${section}" must use "- **Short title** — One short plain sentence." format.`,
                    );
                }
                const title = match[1].trim();
                const body = plainBulletText(match[2]);
                if (!title || title.length > MAX_TITLE_CHARS) {
                    throw new Error(
                        `${sourceLabel}:${lineNo}: title "${title}" is ${title.length} chars (max ${MAX_TITLE_CHARS}); keep titles short and scannable.`,
                    );
                }
                if (!body || body.length > MAX_BODY_CHARS) {
                    throw new Error(
                        `${sourceLabel}:${lineNo}: bullet body under "${title}" is ${body.length} chars (max ${MAX_BODY_CHARS}); keep each item to 1–2 short plain sentences.`,
                    );
                }
                for (const { re, label } of JARGON_PATTERNS) {
                    const hit = re.exec(text);
                    if (hit) {
                        throw new Error(
                            `${sourceLabel}:${lineNo}: avoid ${label} ("${hit[0]}") in user-facing release notes; roll behind-the-scenes changes into one plain line and keep technical details in CHANGELOG.md.`,
                        );
                    }
                }
            }
        }

        const allBullets = sectionBullets.get("All devices") || [];
        for (const device of DEVICE_SECTIONS) {
            const combined = [...allBullets, ...(sectionBullets.get(device) || [])];
            if (combined.length > MAX_BULLETS_PER_DEVICE) {
                throw new Error(
                    `${sourceLabel}: ${device} gets ${combined.length} bullets ("All devices" + "${device}"), exceeding the max of ${MAX_BULLETS_PER_DEVICE}; group related changes so the summary stays digestible.`,
                );
            }
            const tvRenderedChars = combined
                .map(({ text }) => `• ${plainBulletText(text)}`)
                .join("\n").length;
            if (tvRenderedChars > MAX_CHARS_PER_DEVICE) {
                throw new Error(
                    `${sourceLabel}: ${device} summary is ${tvRenderedChars} chars (max ${MAX_CHARS_PER_DEVICE}); tighten wording so it stays easy to scan and never truncates on TV.`,
                );
            }
        }
    }

    return markdown.replace(/\r\n?/g, "\n").trim();
}

export function renderReleaseBody(notesMarkdown, sourceLabel = "release notes", options = {}) {
    const cleanNotes = validateReleaseNotes(notesMarkdown, sourceLabel, options);
    return `${cleanNotes}\n\n${DOWNLOAD_HELP}\n`;
}

export function notesPathFor(version, base = here) {
    const cleanVersion = String(version || "").trim().replace(/^v/, "");
    if (!cleanVersion || !/^\d+\.\d+\.\d+$/.test(cleanVersion)) {
        throw new Error(`Invalid release version "${version}". Expected X.Y.Z.`);
    }
    return join(base, "notes", `${cleanVersion}.md`);
}

export function readNotesForVersion(version, base = here) {
    const filePath = notesPathFor(version, base);
    const rel = `vera/notes/${String(version).trim().replace(/^v/, "")}.md`;
    if (!existsSync(filePath)) {
        throw new Error(
            `Missing release notes file ${rel}. Create it with "## What's new" and applicable device sections (${ALLOWED_SECTIONS.join(", ")}) before publishing.`,
        );
    }
    return { rel, content: readFileSync(filePath, "utf8") };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const mode = args[0];
    const version = args[1];
    try {
        if ((mode !== "--check" && mode !== "--render") || !version) {
            throw new Error("Usage: node vera/release-notes.mjs (--check|--render) <version>");
        }
        const { rel, content } = readNotesForVersion(version);
        if (mode === "--check") {
            validateReleaseNotes(content, rel, { version });
            console.log(`ok: ${rel} is valid`);
        } else {
            process.stdout.write(renderReleaseBody(content, rel, { version }));
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (process.env.GITHUB_ACTIONS === "true") {
            console.error(`::error::${msg}`);
        } else {
            console.error(msg);
        }
        process.exit(1);
    }
}
