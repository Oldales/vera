// Generates per-build Vera Beta release notes from git commits since the previous beta or release tag.
//
// Usage:
//   node vera/beta-notes.mjs --version 2.38.633.341 --branch beta/foo --sha abcdef1234 \
//     [--base <ref>] [--out-whats-new beta-whats-new.md] [--out-release beta-release-notes.md] [--out-ios-summary beta-ios-summary.txt]
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    ALLOWED_CATEGORIES,
    ALLOWED_SECTIONS,
    JARGON_PATTERNS,
    MAX_BODY_CHARS,
    MAX_BULLETS_PER_DEVICE,
    MAX_CHARS_PER_DEVICE,
    MAX_TITLE_CHARS,
    extractDeviceNotes,
    renderDevicePlainSummary,
    validateReleaseNotes,
} from "./release-notes.mjs";

const DEVICE_SECTIONS = ALLOWED_SECTIONS.filter((s) => s !== "All devices");

const NON_APP_TYPES = ["chore", "docs", "ci", "test", "tests", "build", "style"];
const APP_CONVENTIONAL_TYPES = new Map([
    ["feat", "New"],
    ["feature", "New"],
    ["add", "New"],
    ["fix", "Fixed"],
    ["bugfix", "Fixed"],
    ["hotfix", "Fixed"],
    ["perf", "Improved"],
    ["refactor", "Improved"],
    ["ui", "Improved"],
    ["sec", "Improved"],
    ["security", "Improved"],
]);
const ALL_CONVENTIONAL_TYPES = new Set([...NON_APP_TYPES, ...APP_CONVENTIONAL_TYPES.keys()]);

const NON_APP_SCOPES = new Set([
    ...NON_APP_TYPES,
    "deps",
    "repo",
    "infra",
    "tools",
    "worker",
    "catalog-builder",
    "catalog builder",
    "proofs",
    "lean",
    "scripts",
    "workflow",
    "workflows",
    "readme",
    "changelog",
    "agents",
]);

const NOISE_SUBJECT_RE = new RegExp(
    `^(?:merge\\b|revert(?:\\([^)]*\\))?!?[:\\s"]|bump\\s+\\S+\\s+from\\s+\\S+\\s+to\\s+\\S+|(?:${NON_APP_TYPES.join("|")})(?:\\([^)]*\\))?!?:|release:\\s*vera\\b|\\d+\\.\\d+(?:\\.\\d+)?\\s*:|wip\\b|fixup!|squash!)`,
    "i",
);

const CONVENTIONAL_RE = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/i;

const PLATFORM_SCOPES = new Map([
    ["phone", "Android phone and tablet"],
    ["mobile", "Android phone and tablet"],
    ["android", "Android phone and tablet"],
    ["android phone", "Android phone and tablet"],
    ["android tablet", "Android phone and tablet"],
    ["tv", "TV"],
    ["tv2", "TV"],
    ["tvui", "TV"],
    ["android tv", "TV"],
    ["fire tv", "TV"],
    ["google tv", "TV"],
    ["ios", "iPhone and iPad"],
    ["iphone", "iPhone and iPad"],
    ["ipad", "iPhone and iPad"],
    ["iphone and ipad", "iPhone and iPad"],
    ["desktop", "Windows"],
    ["win", "Windows"],
    ["windows", "Windows"],
]);

const DEFAULT_AREA_FOR_DEVICE = new Map([
    ["All devices", "General"],
    ["Android phone and tablet", "Android"],
    ["TV", "TV"],
    ["Windows", "Windows"],
    ["iPhone and iPad", "iPhone and iPad"],
]);

const AREA_LABELS = new Map([
    ["more-like", "More Like This"],
    ["title-page", "Title page"],
    ["title", "Title page"],
    ["player", "Player"],
    ["playback", "Playback"],
    ["subtitles", "Subtitles"],
    ["subtitle", "Subtitles"],
    ["audio", "Audio"],
    ["cast", "Casting"],
    ["casting", "Casting"],
    ["search", "Search"],
    ["library", "Library"],
    ["home", "Home"],
    ["discover", "Discover"],
    ["settings", "Settings"],
    ["profile", "Profile"],
    ["profiles", "Profiles"],
    ["sync", "Sync"],
    ["party", "Watch party"],
    ["stats", "Stats"],
    ["diary", "Watch diary"],
    ["moods", "Moods"],
    ["downloads", "Downloads"],
    ["download", "Downloads"],
    ["updates", "Updates"],
    ["update", "Updates"],
    ["notes", "Release notes"],
    ["release-notes", "Release notes"],
    ["setup", "Setup guide"],
    ["branding", "App icons"],
    ["lumi", "Lumi"],
    ["picker", "Stream picker"],
    ["streams", "Streams"],
    ["adult", "18+ safety"],
    ["safety", "Safety"],
    ["ui", "Interface"],
]);

const EXTRA_BETA_INTERNAL_RE = /\b[\w-]+\.(?:yml|yaml|xml|gradle|sh|py)\b|(?:\/[a-z0-9._-]+){2,}|\b(?:brotli|c2 fast path|isolated pool cache|pool cache|static ids|workflow|github actions|unit tests?|lean 4)\b/i;

function isInternalOrJargon(text) {
    return JARGON_PATTERNS.some(({ re }) => re.test(text)) || EXTRA_BETA_INTERNAL_RE.test(text);
}

function truncateAtWord(text, maxChars) {
    if (text.length <= maxChars) return text;
    const cut = text.slice(0, maxChars - 1);
    const space = cut.lastIndexOf(" ");
    const base = (space > maxChars * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:\s]+$/, "");
    return `${base}…`;
}

function capitalizeSentenceStart(text) {
    if (!text) return "";
    // Preserve camelCase/lowercase product names like iPhone, iPad, iOS, macOS, tvOS, mpv.
    if (/^(?:[a-z]+[A-Z]|mpv\b)/.test(text)) return text;
    return text[0].toUpperCase() + text.slice(1);
}

function cleanSentence(raw) {
    let text = String(raw || "")
        .replace(/\s*\(#\d+\)\s*$/, "")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!text) return "";
    text = capitalizeSentenceStart(text);
    if (!/[.!?…]$/.test(text)) text += ".";
    if (text.length > MAX_BODY_CHARS) {
        text = truncateAtWord(text, MAX_BODY_CHARS);
    }
    return text;
}

function formatAreaLabel(scopeToken) {
    const raw = String(scopeToken || "").trim();
    const key = raw.toLowerCase();
    if (!key || NON_APP_SCOPES.has(key) || key === "all" || key === "core" || key === "catalog") return null;
    if (AREA_LABELS.has(key)) return AREA_LABELS.get(key);
    const cleaned = raw.replace(/[-_/]+/g, " ").replace(/[*:`]/g, "").replace(/\s+/g, " ").trim();
    if (!cleaned) return null;
    const label = cleaned === cleaned.toLowerCase() ? capitalizeSentenceStart(cleaned) : cleaned;
    return label.length <= MAX_TITLE_CHARS ? label : truncateAtWord(label, MAX_TITLE_CHARS);
}

function categoryFromType(type, description) {
    const t = String(type || "").toLowerCase();
    if (APP_CONVENTIONAL_TYPES.has(t)) return APP_CONVENTIONAL_TYPES.get(t);
    const lower = String(description || "").toLowerCase();
    if (/^(?:fix|fixed|fixes|stop|prevent|resolve|correct)\b/.test(lower)) return "Fixed";
    if (/^(?:add|added|introduce|new|support)\b/.test(lower)) return "New";
    return "Improved";
}

function isKnownPrefixToken(token) {
    const lower = String(token || "").trim().toLowerCase();
    return PLATFORM_SCOPES.has(lower) || AREA_LABELS.has(lower) || NON_APP_SCOPES.has(lower);
}

function splitScopeTokens(rawScope) {
    return String(rawScope || "")
        .split(/(?:\s*[,/]\s*|\s+and\s+)/i)
        .map((s) => s.trim())
        .filter(Boolean);
}

/**
 * Classifies one git commit subject into target device section(s), category (`New` | `Improved` | `Fixed`),
 * short area label, and plain-language description.
 * Returns `{ internal: true, devices }` when a commit is technical/internal (rolled into one plain line),
 * or `null` for non-user-facing noise (merges, reverts, dependabot bumps, docs, CI, tests, server/tooling).
 */
export function classifyCommit(subject) {
    const trimmed = String(subject || "").trim();
    if (!trimmed || NOISE_SUBJECT_RE.test(trimmed)) return null;

    let type = "";
    let rawScope = "";
    let rest = trimmed;

    const conv = CONVENTIONAL_RE.exec(trimmed);
    if (conv && ALL_CONVENTIONAL_TYPES.has(conv[1].toLowerCase())) {
        type = conv[1];
        rawScope = conv[2] || "";
        rest = conv[4];
    } else {
        const prefix = /^([A-Za-z][A-Za-z0-9 ._-]{0,28}):\s+(.+)$/.exec(trimmed);
        if (prefix) {
            const prefixTokens = splitScopeTokens(prefix[1]);
            if (prefixTokens.length > 0 && prefixTokens.every(isKnownPrefixToken)) {
                rawScope = prefix[1];
                rest = prefix[2];
            }
        }
    }

    const tokens = splitScopeTokens(rawScope);

    // Drop pure non-app / server-tooling / doc-file commits (e.g. "Catalog builder: ...", "README: ...")
    if (tokens.length > 0 && tokens.every((t) => NON_APP_SCOPES.has(t.toLowerCase()))) {
        return null;
    }

    const matchedDevices = [];
    let area = null;
    for (const token of tokens) {
        const lower = token.toLowerCase();
        if (PLATFORM_SCOPES.has(lower)) {
            const mapped = PLATFORM_SCOPES.get(lower);
            if (!matchedDevices.includes(mapped)) matchedDevices.push(mapped);
        } else if (!area) {
            area = formatAreaLabel(token);
        }
    }

    const devices =
        matchedDevices.length === 0 || matchedDevices.length === DEVICE_SECTIONS.length
            ? ["All devices"]
            : matchedDevices;

    const description = cleanSentence(rest);
    if (!description) return null;

    // Security/plumbing or commits containing filenames/internal jargon (checked on both raw and cleaned text)
    // roll into one plain-language line so beta builds never leak jargon or trip strict validation.
    const tLower = type.toLowerCase();
    const resolvedArea = area || DEFAULT_AREA_FOR_DEVICE.get(devices[0]) || "General";
    if (
        tLower === "sec" ||
        tLower === "security" ||
        tLower === "refactor" ||
        isInternalOrJargon(trimmed) ||
        isInternalOrJargon(description) ||
        isInternalOrJargon(resolvedArea)
    ) {
        return { internal: true, devices };
    }

    const category = categoryFromType(type, description);
    return {
        devices,
        category,
        area,
        description,
    };
}

/**
 * Round-robin trims category arrays inside one section so `New` never starves `Improved` or `Fixed`.
 */
function trimSectionFairly(categoryMap, budget) {
    const total = ALLOWED_CATEGORIES.reduce((n, c) => n + categoryMap.get(c).length, 0);
    if (total <= budget) return;
    const kept = new Map(ALLOWED_CATEGORIES.map((c) => [c, []]));
    let count = 0;
    let index = 0;
    while (count < budget) {
        let progressed = false;
        for (const cat of ALLOWED_CATEGORIES) {
            const src = categoryMap.get(cat);
            if (index < src.length && count < budget) {
                kept.get(cat).push(src[index]);
                count += 1;
                progressed = true;
            }
        }
        if (!progressed) break;
        index += 1;
    }
    for (const cat of ALLOWED_CATEGORIES) {
        categoryMap.set(cat, kept.get(cat));
    }
}

/**
 * Formats a list of commit subjects into a strict, plain-language `## What's new` markdown document
 * with device `###` sections and `#### New` / `#### Improved` / `#### Fixed` category headings.
 * Validated through `validateReleaseNotes(..., { strict: true })`.
 */
export function formatBetaWhatsNew(subjects, { maxPerDevice = Math.min(12, MAX_BULLETS_PER_DEVICE) } = {}) {
    const sections = new Map(
        ALLOWED_SECTIONS.map((s) => [s, new Map(ALLOWED_CATEGORIES.map((c) => [c, []]))]),
    );
    const seen = new Set();
    const internalDevices = new Set();

    for (const subject of subjects || []) {
        const item = classifyCommit(subject);
        if (!item) continue;
        if (item.internal) {
            for (const device of item.devices) internalDevices.add(device);
            continue;
        }
        for (const device of item.devices) {
            const area = item.area || DEFAULT_AREA_FOR_DEVICE.get(device) || "General";
            const bullet = `- **${area}:** ${item.description}`;
            const dedupeKey = `${device}|${item.category}|${bullet.toLowerCase()}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            sections.get(device).get(item.category).push(bullet);
        }
    }

    // Roll behind-the-scenes/jargon commits into one plain line without duplicating All devices + per-device.
    const underTheHood = "- **Under the hood:** Performance, reliability, and behind-the-scenes improvements.";
    if (internalDevices.has("All devices")) {
        const list = sections.get("All devices").get("Improved");
        if (!list.includes(underTheHood)) list.push(underTheHood);
    } else {
        for (const device of internalDevices) {
            const list = sections.get(device).get("Improved");
            if (!list.includes(underTheHood)) list.push(underTheHood);
        }
    }

    // Reserve up to 4 slots for device-specific items when any device section has items so All devices never starves them.
    const maxDeviceItems = Math.max(
        0,
        ...DEVICE_SECTIONS.map((d) =>
            ALLOWED_CATEGORIES.reduce((n, c) => n + sections.get(d).get(c).length, 0),
        ),
    );
    const reservedForDevice = maxDeviceItems > 0 ? Math.min(maxDeviceItems, Math.min(4, Math.floor(maxPerDevice / 3))) : 0;
    const allBudget = Math.max(1, maxPerDevice - reservedForDevice);
    trimSectionFairly(sections.get("All devices"), allBudget);

    const actualAllCount = ALLOWED_CATEGORIES.reduce((n, c) => n + sections.get("All devices").get(c).length, 0);
    for (const device of DEVICE_SECTIONS) {
        const deviceBudget = Math.max(0, maxPerDevice - actualAllCount);
        trimSectionFairly(sections.get(device), deviceBudget);
    }

    // Ensure every device's combined rendered length stays within MAX_CHARS_PER_DEVICE using the shared renderer.
    const renderedLength = (allMap, devMap) => {
        const groups = Object.fromEntries(
            ALLOWED_CATEGORIES.map((cat) => [
                cat,
                [...allMap.get(cat), ...(devMap ? devMap.get(cat) : [])].map((b) => b.slice(2)),
            ]),
        );
        return renderDevicePlainSummary([], groups).length;
    };
    const popFromLargest = (map) => {
        let bestCat = null;
        let bestLen = 0;
        for (const cat of ALLOWED_CATEGORIES) {
            const len = map.get(cat).length;
            if (len > bestLen) {
                bestLen = len;
                bestCat = cat;
            }
        }
        if (bestCat && bestLen > 0) {
            map.get(bestCat).pop();
            return true;
        }
        return false;
    };
    const allMap = sections.get("All devices");
    while (renderedLength(allMap, null) > MAX_CHARS_PER_DEVICE && popFromLargest(allMap)) {
        // trim All devices until it fits on its own
    }
    for (const device of DEVICE_SECTIONS) {
        const devMap = sections.get(device);
        while (renderedLength(allMap, devMap) > MAX_CHARS_PER_DEVICE) {
            if (!popFromLargest(devMap) && !popFromLargest(allMap)) break;
        }
    }

    const out = ["## What's new"];
    let any = false;
    for (const device of ALLOWED_SECTIONS) {
        const cats = sections.get(device);
        const nonEmpty = ALLOWED_CATEGORIES.filter((c) => cats.get(c).length > 0);
        if (nonEmpty.length === 0) continue;
        any = true;
        out.push("", `### ${device}`);
        for (const cat of nonEmpty) {
            out.push(`#### ${cat}`);
            for (const bullet of cats.get(cat)) out.push(bullet);
            out.push("");
        }
        if (out[out.length - 1] === "") out.pop();
    }

    if (!any) {
        out.push("", "### All devices", "#### Improved", "- **Beta build:** General fixes and behind-the-scenes updates.");
    }

    const markdown = `${out.join("\n").trim()}\n`;
    validateReleaseNotes(markdown, "beta-whats-new.md", { strict: true });
    return markdown;
}

export function renderBetaReleaseBody({ version, branch, sha, whatsNew }) {
    const shortSha = String(sha || "").trim().slice(0, 12);
    const branchLabel = branch ? ` from branch \`${branch}\`` : "";
    const shaLabel = shortSha ? ` (${shortSha})` : "";
    const cleanWhatsNew = String(whatsNew || "").trim();
    const about = [
        "## About this beta",
        "",
        `Vera Beta ${version}: the Android phone and TV test apps${branchLabel}${shaLabel}.`,
        "",
        "Phone: Vera-Beta.apk (or its arm64-v8a / armeabi-v7a copy). Fire TV, Android TV, Google TV: Vera-TV-Beta.apk (or its arm64-v8a / armeabi-v7a copy).",
        "",
        "Each installs beside Vera (as **Vera Beta** / **Vera TV Beta**) and updates itself from the newest beta. Not for everyone: the released apps never see it.",
    ].join("\n");
    return cleanWhatsNew ? `${cleanWhatsNew}\n\n${about}\n` : `${about}\n`;
}

/** Plain-text iOS summary for SideStore/AltStore's `localizedDescription`. */
export function renderIosBetaSummary(whatsNew, version) {
    const extracted = extractDeviceNotes(whatsNew, "iPhone and iPad");
    if (!extracted) return `Test build ${version}`;
    const lines = [];
    for (const raw of extracted.split("\n")) {
        const trimmed = raw.trim();
        if (!trimmed) {
            if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
            continue;
        }
        const heading = /^####\s+(.+)$/.exec(trimmed);
        if (heading) {
            lines.push(heading[1].trim());
            continue;
        }
        const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
        if (bullet) {
            const plain = bullet[1]
                .replace(/\[([^\]]+)]\([^)]+\)/g, "$1")
                .replace(/\*\*([^*]+)\*\*/g, "$1")
                .replace(/`([^`]+)`/g, "$1")
                .trim();
            if (plain) lines.push(`• ${plain}`);
        }
    }
    const text = lines.join("\n").trim();
    return text || `Test build ${version}`;
}

function warn(message) {
    if (process.env.GITHUB_ACTIONS === "true") {
        console.error(`::warning::${message}`);
    } else {
        console.error(`warning: ${message}`);
    }
}

function gitRequired(args, cwd) {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function gitOptional(args, cwd) {
    try {
        return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
        return "";
    }
}

/**
 * Finds the closest ancestor `beta-*` or `v*` tag across all parents of `HEAD^` (including merge commits).
 * Returns `""` with a warning when no previous tag is reachable in the clone.
 */
function findPreviousTag(cwd) {
    const tagsRaw = gitOptional(["tag", "--merged", "HEAD^", "--list", "beta-*", "v[0-9]*"], cwd);
    const candidates = tagsRaw ? tagsRaw.split(/\r?\n/).map((t) => t.trim()).filter(Boolean) : [];

    let bestTag = "";
    let bestCount = Number.POSITIVE_INFINITY;
    for (const tag of candidates) {
        const countStr = gitOptional(["rev-list", "--count", `${tag}..HEAD`], cwd);
        const count = Number.parseInt(countStr, 10);
        if (Number.isFinite(count) && count > 0 && count < bestCount) {
            bestCount = count;
            bestTag = tag;
        }
    }
    if (!bestTag) {
        warn("beta-notes: no ancestor beta-* or v* tag found before HEAD; falling back to recent branch commits.");
    }
    return bestTag;
}

/** Paths no app is built from. A commit that touches nothing else changes no beta, whatever its subject says. */
const NON_APP_PATHS = [
    "**/*.md",
    "ios/install/**", // the install guide is a website
    "ios/Tests/**",
    "vera/test/**",
    "vera/proofs/**",
    "app/test/**",
    "tv/app/src/test*/**",
    "tv/app/src/androidTest*/**",
];

/** Subjects of the commits since `baseRef` that touch something an app is built from, newest first. */
export function readCommitSubjects(baseRef, cwd) {
    const range = baseRef ? ["-n", "30", `${baseRef}..HEAD`] : ["-n", "10", "HEAD"];
    // git filters, so skipped commits don't use up the limit. --full-history: with paths given, git would otherwise
    // leave out whole merged branches.
    const paths = [":(top)", ...NON_APP_PATHS.map((path) => `:(top,exclude,glob)${path}`)];
    const raw = gitRequired(["log", "--no-merges", "--full-history", "--pretty=format:%s", ...range, "--", ...paths], cwd);
    return raw ? raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
}

function writeOut(filePath, content) {
    if (!filePath) return;
    mkdirSync(dirname(resolve(filePath)), { recursive: true });
    writeFileSync(filePath, content, "utf8");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const arg = (name) => {
        const at = process.argv.indexOf(`--${name}`);
        return at < 0 ? "" : process.argv[at + 1] || "";
    };
    const version = arg("version");
    if (!version) {
        console.error("Usage: node vera/beta-notes.mjs --version <V> [--branch <B>] [--sha <SHA>] [--base <REF>] [--out-whats-new <file>] [--out-release <file>] [--out-ios-summary <file>]");
        process.exit(1);
    }
    const branch = arg("branch");
    const sha = arg("sha");
    const cwd = process.cwd();
    const baseRef = arg("base") || findPreviousTag(cwd);
    const subjects = readCommitSubjects(baseRef, cwd);
    const whatsNew = formatBetaWhatsNew(subjects);
    const releaseBody = renderBetaReleaseBody({ version, branch, sha, whatsNew });
    const iosSummary = renderIosBetaSummary(whatsNew, version);

    const outWhatsNew = arg("out-whats-new");
    const outRelease = arg("out-release");
    const outIosSummary = arg("out-ios-summary");

    writeOut(outWhatsNew, whatsNew);
    writeOut(outRelease, releaseBody);
    writeOut(outIosSummary, `${iosSummary}\n`);

    if (!outWhatsNew && !outRelease && !outIosSummary) {
        process.stdout.write(releaseBody);
    } else {
        console.log(`beta-notes: ${subjects.length} commit(s)${baseRef ? ` since ${baseRef}` : ""} -> ${version}`);
    }
}
