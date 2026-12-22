// The watch diary: POST /diary (the API is in vera/stats/contract.js, the merge in vera/stats/merge.js, the tables in
// vera/sync/diary.sql). STUB: Stream A writes it. A 503 is what any client reads as "not here, keep the lines".
async function keepDiary(request, _env, _account) {
  return reply(request, 503, { error: "The watch diary isn't on this sync server yet." });
}
