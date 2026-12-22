import { app } from "electron";

/** Developer tools can read a signed-in account and its links: an installed Vera has them only when started with --devtools. */
export function devToolsAllowed(): boolean {
    return !app.isPackaged || process.argv.includes("--devtools");
}
