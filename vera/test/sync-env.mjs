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

/** The database as a save sees it when something else happens between its read and its write: first() runs once, just
 *  before the account's row is written. */
export const racing = (db, first) => {
  let raced = false;
  const held = (s) => ({ ...s, bind: (...v) => held(s.bind(...v)), run: async () => { if (!raced) { raced = true; await first(); } return s.run(); } });
  return { ...db, prepare: (sql) => (/^(INSERT INTO|UPDATE) sync_accounts\b/.test(sql) ? held(db.prepare(sql)) : db.prepare(sql)) };
};
