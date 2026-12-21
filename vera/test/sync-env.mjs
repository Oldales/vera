// Explicit test bindings; production never gets a limiter bypass.
// Remote /log is fail-closed in production (ENABLE_REMOTE_LOG defaults to false);
// test fixtures pass ENABLE_REMOTE_LOG: "true" by default and override to "false"/undefined when testing disabled behavior.
export const syncEnv = (DB, extra = {}) => ({
  DB,
  IP_LIMIT: { limit: async () => ({ success: true }) },
  ACCOUNT_LIMIT: { limit: async () => ({ success: true }) },
  ENABLE_REMOTE_LOG: "true",
  ...extra,
});
