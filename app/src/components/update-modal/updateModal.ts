import TemplateCache from "../../utils/templateCache";

const EMPTY_WINDOWS_RELEASE_NOTES = "A new version of Vera is ready to install.";

function escapeHtml(text: string): string {
    return String(text ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
    }[c] as string));
}

function formatInline(escaped: string): string {
    return escaped
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

export function renderReleaseNotes(releaseNotes: string): string {
    const lines = String(releaseNotes || "No release notes available.").replace(/\r\n?/g, "\n").split("\n");
    const out: string[] = [];
    let inList = false;
    let para: string[] = [];

    const flushPara = () => {
        if (!para.length) return;
        out.push(`<p>${para.join("<br>")}</p>`);
        para = [];
    };
    const closeList = () => {
        if (!inList) return;
        out.push("</ul>");
        inList = false;
    };

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
            flushPara();
            closeList();
            continue;
        }
        const heading = /^(#{1,3})\s+(.*)$/.exec(line);
        if (heading) {
            flushPara();
            closeList();
            const level = heading[1].length;
            out.push(`<h${level}>${formatInline(escapeHtml(heading[2]))}</h${level}>`);
            continue;
        }
        const item = /^(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
        if (item) {
            flushPara();
            if (!inList) {
                out.push("<ul>");
                inList = true;
            }
            out.push(`<li>${formatInline(escapeHtml(item[1]))}</li>`);
            continue;
        }
        closeList();
        para.push(formatInline(escapeHtml(rawLine.trimEnd())));
    }
    flushPara();
    closeList();
    return out.join("\n");
}

export async function getUpdateModalTemplate(currentVersion: string, latestVersion: string, releaseNotes: string): Promise<string> {
    const template = TemplateCache.load(__dirname, 'update-modal');
    const markdown = renderReleaseNotes(String(releaseNotes ?? "").trim() || EMPTY_WINDOWS_RELEASE_NOTES);

    return template
        .replace("{{ releaseNotes }}", () => markdown)
        .replace(/\{\{\s*currentVersion\s*\}\}/g, () => escapeHtml(currentVersion))
        .replace(/\{\{\s*newVersion\s*\}\}/g, () => escapeHtml(latestVersion));
}
