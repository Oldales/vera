// Vera release notes validator, per-device extractor, and GitHub release body generator.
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

export const ALLOWED_CATEGORIES = [
    "New",
    "Improved",
    "Fixed",
];

const DEVICE_SECTIONS = ALLOWED_SECTIONS.filter((s) => s !== "All devices");

export const STRICT_NOTES_MIN_VERSION = [2, 38, 624];
export const MAX_BULLETS_PER_DEVICE = 15;
export const MAX_TITLE_CHARS = 45;
export const MAX_BODY_CHARS = 220;
export const MAX_CHARS_PER_DEVICE = 1800;

// Compact Mihon-style area prefix (`**Area:** description`) or Vera titled bullet (`**Title** — description`).
const AREA_BULLET_RE = /^\*\*([^*:]+):\*\*\s+(.+)$/;
const TITLED_BULLET_RE = /^\*\*([^*]+)\*\*\s+—\s+(.+)$/;

export const JARGON_PATTERNS = [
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

/**
 * Renders merged general + categorized bullets for one device into the plain text used for
 * `MAX_CHARS_PER_DEVICE` enforcement (shared by `vera/release-notes.mjs` and `vera/beta-notes.mjs`).
 */
export function renderDevicePlainSummary(generalTexts, groupsByCategory) {
    const renderedLines = [];
    for (const text of generalTexts || []) {
        renderedLines.push(`• ${plainBulletText(text)}`);
    }
    for (const name of ALLOWED_CATEGORIES) {
        const items = groupsByCategory?.[name] || [];
        if (items.length === 0) continue;
        if (renderedLines.length > 0) renderedLines.push("");
        renderedLines.push(name);
        for (const text of items) renderedLines.push(`• ${plainBulletText(text)}`);
    }
    return renderedLines.join("\n");
}

function createEmptyBuckets() {
    return { general: [], New: [], Improved: [], Fixed: [] };
}

function categoryKey(heading) {
    const lower = String(heading || "").trim().toLowerCase();
    if (lower === "new") return "New";
    if (lower === "improved") return "Improved";
    if (lower === "fixed") return "Fixed";
    return null;
}

/**
 * Extracts and merges `All devices` + `deviceSection` notes from a GitHub release body or `whats-new.md`,
 * preserving `New` -> `Improved` -> `Fixed` category order (proved in `vera/proofs/ReleaseNotesSpec.lean`).
 */
export function extractDeviceNotes(body, deviceSection) {
    if (typeof body !== "string" || !body.trim()) return null;
    const targetLower = String(deviceSection || "").trim().toLowerCase();
    const allBuckets = createEmptyBuckets();
    const devBuckets = createEmptyBuckets();

    let inWhatsNew = false;
    let currentBuckets = null;
    let currentCategory = null;
    let activeList = null;
    let inBullet = false;

    for (const rawLine of body.replace(/\r\n?/g, "\n").split("\n")) {
        const trimmed = rawLine.trim();

        if (!inWhatsNew) {
            if (/^##\s+what['\u2019]s\s+new$/i.test(trimmed)) {
                inWhatsNew = true;
            }
            continue;
        }

        if (/^#{1,2}\s+/.test(trimmed)) break;

        const subMatch = /^###\s+(.+)$/.exec(trimmed);
        if (subMatch) {
            const heading = subMatch[1].trim().toLowerCase();
            if (heading === "all devices") currentBuckets = allBuckets;
            else if (heading === targetLower) currentBuckets = devBuckets;
            else currentBuckets = null;
            currentCategory = "general";
            activeList = currentBuckets ? currentBuckets.general : null;
            inBullet = false;
            continue;
        }

        const catMatch = /^####\s+(.+)$/.exec(trimmed);
        if (catMatch) {
            const key = categoryKey(catMatch[1]);
            if (key && currentBuckets) {
                currentCategory = key;
                activeList = currentBuckets[key];
            } else {
                currentCategory = null;
                activeList = null;
            }
            inBullet = false;
            continue;
        }

        if (/^#{5,6}\s+/.test(trimmed)) {
            currentCategory = null;
            activeList = null;
            inBullet = false;
            continue;
        }

        if (!trimmed) {
            inBullet = false;
            continue;
        }

        if (!activeList || !currentCategory) continue;

        const bulletMatch = /^[-*]\s+(.+)$/.exec(trimmed);
        if (bulletMatch) {
            const text = bulletMatch[1].trim();
            if (text) {
                activeList.push(`- ${text}`);
                inBullet = true;
            } else {
                inBullet = false;
            }
        } else if (inBullet && activeList.length > 0) {
            activeList[activeList.length - 1] = `${activeList[activeList.length - 1]} ${trimmed}`;
        }
    }

    const general = [...allBuckets.general, ...devBuckets.general];
    const groups = ALLOWED_CATEGORIES.map((name) => ({
        name,
        items: [...allBuckets[name], ...devBuckets[name]],
    })).filter((g) => g.items.length > 0);

    if (general.length === 0 && groups.length === 0) return null;
    if (groups.length === 0) return general.join("\n");

    const blocks = [];
    if (general.length > 0) blocks.push(general.join("\n"));
    for (const { name, items } of groups) {
        blocks.push(`#### ${name}\n${items.join("\n")}`);
    }
    return blocks.join("\n\n");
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
    const sectionBuckets = new Map();
    const sectionSeenCategories = new Map();
    let currentSection = null;
    let currentCategory = null;
    let currentSectionBullets = 0;
    let currentCategoryBullets = 0;
    let totalBullets = 0;
    let inBullet = false;

    const assertCategoryNotEmpty = (lineNo) => {
        if (currentSection !== null && currentCategory !== null && currentCategoryBullets === 0) {
            const loc = lineNo ? `${sourceLabel}:${lineNo}` : sourceLabel;
            throw new Error(
                `${loc}: category "#### ${currentCategory}" under "### ${currentSection}" has no bullets; omit empty categories.`,
            );
        }
    };

    const assertSectionNotEmpty = (lineNo) => {
        assertCategoryNotEmpty(lineNo);
        if (currentSection !== null && currentSectionBullets === 0) {
            const loc = lineNo ? `${sourceLabel}:${lineNo}` : sourceLabel;
            throw new Error(
                `${loc}: section "### ${currentSection}" has no bullets; omit device headings with nothing to say.`,
            );
        }
    };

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
                `${sourceLabel}:${lineNo}: unexpected heading "${trimmed}". Put only "## What's new", device "### ..." sections, and optional "#### New|Improved|Fixed" headings in the notes file; "## Which file do I download?" is appended automatically.`,
            );
        }

        if (/^#{5,}\s+/.test(trimmed)) {
            throw new Error(`${sourceLabel}:${lineNo}: unsupported heading level "${trimmed}".`);
        }

        const catMatch = /^####\s+(.+)$/.exec(trimmed);
        if (catMatch) {
            if (currentSection === null) {
                throw new Error(
                    `${sourceLabel}:${lineNo}: expected a device heading ("### All devices", "### Android phone and tablet", "### TV", "### Windows", or "### iPhone and iPad") before "${trimmed}".`,
                );
            }
            assertCategoryNotEmpty(lineNo);
            const name = catMatch[1].trim();
            if (!ALLOWED_CATEGORIES.includes(name)) {
                throw new Error(
                    `${sourceLabel}:${lineNo}: unknown category heading "#### ${name}". Allowed categories: ${ALLOWED_CATEGORIES.join(", ")}.`,
                );
            }
            const buckets = sectionBuckets.get(currentSection);
            if (currentCategory === null && buckets.general.length > 0) {
                throw new Error(
                    `${sourceLabel}:${lineNo}: cannot mix uncategorized bullets and "#### ${name}" inside "### ${currentSection}"; put every bullet under a category heading or omit category headings in this section.`,
                );
            }
            const seenCats = sectionSeenCategories.get(currentSection);
            if (seenCats.has(name)) {
                throw new Error(
                    `${sourceLabel}:${lineNo}: duplicate category "#### ${name}" under "### ${currentSection}".`,
                );
            }
            seenCats.add(name);
            currentCategory = name;
            currentCategoryBullets = 0;
            inBullet = false;
            continue;
        }

        const subMatch = /^###\s+(.+)$/.exec(trimmed);
        if (subMatch) {
            assertSectionNotEmpty(lineNo);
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
            sectionBuckets.set(name, createEmptyBuckets());
            sectionSeenCategories.set(name, new Set());
            currentSection = name;
            currentCategory = null;
            currentSectionBullets = 0;
            currentCategoryBullets = 0;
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
            const bucketName = currentCategory ?? "general";
            sectionBuckets.get(currentSection)[bucketName].push({ lineNo, text: bulletMatch[1].trim() });
            currentSectionBullets += 1;
            if (currentCategory !== null) currentCategoryBullets += 1;
            totalBullets += 1;
            inBullet = true;
            continue;
        }

        if (inBullet && /^\s+\S/.test(raw) && !/^\s*[*+-]\s+/.test(raw)) {
            const bucketName = currentCategory ?? "general";
            const list = sectionBuckets.get(currentSection)[bucketName];
            list[list.length - 1].text += ` ${trimmed}`;
            continue;
        }

        throw new Error(
            `${sourceLabel}:${lineNo}: expected a "- " bullet under "### ${currentSection}", got "${trimmed}".`,
        );
    }

    assertSectionNotEmpty(null);

    if (totalBullets === 0) {
        throw new Error(`${sourceLabel}: must include at least one device section with a "- " bullet.`);
    }

    if (strict) {
        for (const [section, buckets] of sectionBuckets.entries()) {
            const allInSection = [
                ...buckets.general,
                ...buckets.New,
                ...buckets.Improved,
                ...buckets.Fixed,
            ];
            for (const { lineNo, text } of allInSection) {
                const match = AREA_BULLET_RE.exec(text) || TITLED_BULLET_RE.exec(text);
                if (!match) {
                    throw new Error(
                        `${sourceLabel}:${lineNo}: bullet under "### ${section}" must use "- **Area:** One short plain sentence." or "- **Short title** — One short plain sentence." format.`,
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

        const allBuckets = sectionBuckets.get("All devices") || createEmptyBuckets();
        for (const device of DEVICE_SECTIONS) {
            const devBuckets = sectionBuckets.get(device) || createEmptyBuckets();
            const mergedGeneral = [...allBuckets.general, ...devBuckets.general];
            const mergedGroups = ALLOWED_CATEGORIES.map((name) => ({
                name,
                items: [...allBuckets[name], ...devBuckets[name]],
            })).filter((g) => g.items.length > 0);

            const combinedCount = mergedGeneral.length + mergedGroups.reduce((n, g) => n + g.items.length, 0);
            if (combinedCount > MAX_BULLETS_PER_DEVICE) {
                throw new Error(
                    `${sourceLabel}: ${device} gets ${combinedCount} bullets ("All devices" + "${device}"), exceeding the max of ${MAX_BULLETS_PER_DEVICE}; group related changes so the summary stays digestible.`,
                );
            }

            const groupsByCategory = Object.fromEntries(
                mergedGroups.map(({ name, items }) => [name, items.map(({ text }) => text)]),
            );
            const renderedChars = renderDevicePlainSummary(
                mergedGeneral.map(({ text }) => text),
                groupsByCategory,
            ).length;
            if (renderedChars > MAX_CHARS_PER_DEVICE) {
                throw new Error(
                    `${sourceLabel}: ${device} summary is ${renderedChars} chars (max ${MAX_CHARS_PER_DEVICE}); tighten wording so it stays easy to scan.`,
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
