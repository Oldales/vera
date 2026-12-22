// Finds and remembers which shows are splits, as VeraSeriesMergeClient.kt does on the phone. STUB: Stream S writes it.
//
// createSeriesMergeClient(host, parts)
//   known(id) -> verdict | null | undefined
//     From memory only, never waits. null: known not to be a split. undefined: not looked at yet, and until then it is its
//     own show.
//   resolve(titles: [{ id, name, year }]) -> Promise<Map<id, verdict | null>>
//     Looks up what is missing through parts.metaFetch (why "series"). A title it couldn't check is left out of the map.
//   load() -> Promise<void>     this account's saved verdicts
//   clear() -> void             account switch
export function createSeriesMergeClient(_host, _parts) {
  return {
    known(_id) { return undefined; },
    async resolve(_titles) { return new Map(); },
    async load() {},
    clear() {},
  };
}
