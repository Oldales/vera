import TemplateCache from '../../utils/templateCache';
import { escapeHtml, sanitizeDomId } from '../../utils/WebSecurity';

export function getPromptModalTemplate(
    promptId: string, 
    title: string,
    message: string,
    defaultValue?: string
): string {
    const modalId = `prompt-modal-${sanitizeDomId(promptId)}`;

    const html = TemplateCache.load(__dirname, 'prompt-modal')
        .replace(/\{\{\s*modalId\s*\}\}/g, () => escapeHtml(modalId))
        .replace(/\{\{\s*title\s*\}\}/g, () => escapeHtml(title))
        .replace(/\{\{\s*message\s*\}\}/g, () => escapeHtml(message))
        .replace(/\{\{\s*defaultValue\s*\}\}/g, () => escapeHtml(defaultValue ?? ""));

    return html;
}
