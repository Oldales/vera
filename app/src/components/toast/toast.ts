import TemplateCache from "../../utils/templateCache";
import { escapeHtml } from "../../utils/WebSecurity";

export async function getToastTemplate(id: string, title: string, message: string, status: "success" | "fail" | "info"): Promise<string> {
    const template = TemplateCache.load(__dirname, 'toast');
    let toastStatus: string;

    switch(status) {
        case "success":
            toastStatus = "success-eIDTa";
            break;
        case "fail":
            toastStatus = "error-quyOd";
            break;
        case "info":
            toastStatus = "info-KEWq8";
            break;
    }
    
    // Plain text in, HTML out: titles and messages can hold an addon's or a file's own words. All filled in one
    // pass, so a title that spells "{{ message }}" stays as it is
    const values: Record<string, string> = { id, title, message, status: toastStatus };
    return template.replace(/{{ (id|title|message|status) }}/g, (_, key: string) => escapeHtml(values[key]));
}
