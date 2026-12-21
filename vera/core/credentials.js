// The one list of Vera's credential settings. dxbi.plugin.js (cloudSync's vault, Share your setup, the problem log's
// scrubbing, the browser settings' password fields), vera/sync/vault.mjs and the sync Worker (vera/sync/worker.js,
// synced into tools/profile-sync/worker.js by vera/sync-modules.mjs) all read these. Add a new API-key setting here.

// The API keys someone types into Settings. They follow the account (SHARED_SETTINGS), encrypted with the account's
// recovery key once it has one (vault.mjs), and are scrubbed from every log entry and report.
export const CREDENTIAL_KEYS = Object.freeze(["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey"]);

// The ones Share your setup may hand to another account: never the OpenRouter key, which costs its owner money.
export const SHAREABLE_CREDENTIAL_KEYS = Object.freeze(CREDENTIAL_KEYS.filter((k) => k !== "veraOpenRouterKey"));

// Device-local secrets: never synced, always wiped when the Stremio account changes or signs out.
export const LOCAL_SECRET_SETTINGS = Object.freeze(["veraBorrowedKey"]);
