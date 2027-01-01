// The diary's contract: what one line looks like, its ids, the Worker's /diary API and the numbers every stats module
// uses. Runs in the plugin (all targets) and, as plain script, in the sync Worker, so it is one frozen object and
// adds no other name to either.
//
// THE LINE (on the wire, and in the local store)
//   id          opaque id: hex SHA-256 of the account's salt + the raw id
//   viewer      the viewer the playback started for. The key is [viewer, id]; raw ids hold no viewer
//   titleId     raw title id ("tt1160419", "kitsu:1"), at most 80 bytes
//   videoId     raw video id, series only, at most 120 bytes
//   season, episode
//   type        "movie", "series", …
//   name        at most 100 characters
//   day         local date the session started, "YYYY-MM-DD" ("" for an opinion-only line or an undated estimate)
//   start, end  the recording device's own clock in ms, never changed after the line is made (0 when undated)
//   seconds     time really played
//   duration    the player's length in seconds. Every number on a line is a whole one
//   year, runtime (minutes), cast (3), directors, genres (3)    each may be missing
//   finished    veraFinished's answer (vera/bridge/playback-session.js)
//   opinion, opinionAt    "like", "dislike" or "" (cleared), and when
//   opinionBy, editedBy   the device that wrote that field group, when it isn't `device` (the tie rule needs it). A
//               tombstone has no `device`, so a clear on one always names its own
//   editedAt    when the session fields were last written
//   deletedAt   when the row was deleted. Never removed again, or a late session write would bring the line back
//   device      stats.device() of the device that recorded it
//   source      "vera", "estimated" or "opinion"
//   adult       "clean", "adult" or "legacy" (veraAdultStored); only "clean" lines ever leave the device
// Two rows carry a deletedAt:
//   a tombstone             no titleId and only TOMBSTONE_FIELDS (isTombstone): nothing about what the line was, its class
//                           included. Its opinion can only be a clear newer than the delete, kept so that an older like
//                           can't win later. No Delete all or hard delete changes it, or the line could come back
//   an opinion-only line    source "opinion": a like or dislike newer than the delete brought the row back, without its
//                           session
// The Worker adds, on lines it hands out:
//   seq         the number of the save that changed it last: the pull cursor, and what emptiedSeq is compared with. Every save
//               has the next number, for all that it changes, and all lines of one id have the same one. Never used to merge.
//               0, only on a device: no server's, but one can have the line (store.js, Class and rehash)
//   serverStart, serverEditedAt, serverOpinionAt, serverDeletedAt    (SERVER_TIMES) the times in server time; merges compare
//               these. serverStart is the one accepted first. A device keeps them as they are and sends them along as they
//               are (TIMES, below)
//   serverEnd   serverStart + end - start, at most the server's now; 0 without a start. Never sent
//   madeUnder   the id the line was made under, when the Worker has merged that viewer into `viewer` since. The device
//               keeps it as it was pulled, never sets it, and sends the line under it again: a Delete all belongs to the
//               ids it was pressed for. Two lines of one id that the Worker makes one keep the id with the older Delete
//               all, and with equal ones the kept viewer. Not on a tombstone
// `name` and `type` are labels of the title, not part of the merge: from the session when the row has one, else from the
// opinion. Two devices may name one title differently, so a device takes the Worker's.
// Kept on the device, never sent:
//   rawId       so a new salt can re-hash the row. null for a pulled row whose id no candidate matches (rawIdCandidates): a
//               tombstone of a line this device never had, or an opinion that came back on one. A new salt drops such a row;
//               the device that has the raw id sends it, and the rating is on the title's own row too. A pull never takes
//               away a rawId the row has
//   classPending     waiting for a title lookup
//   streamStubs      [{ text, cut? }], one for each stream the line was played from before the title's class was known
//                    (at most 10, 300 characters each). All of them are checked. cut: it didn't fit, so without a marker
//                    in any of them the line stays "legacy" for good
//   rejected    the Worker's reason; the line stays here and is not sent again until something it was refused for can have
//               changed: a newer write to the line, a new salt, or for VIEWER_DELETED its viewer restored or merged into one
//               that isn't deleted
//   unsent      which parts have a write the Worker hasn't accepted yet: "session", "opinion", "delete" (UNSENT). A row is
//               sent when one of the parts in wireLine's line is among them: the opinion of a deleted 18+ line stays
//               unsent for good. Never "session" on a row that has none: a tombstone or an opinion-only line
//   local       true on a deleted row whose delete is never sent, because no server is known to have its line: a
//               tombstone, or an opinion that came back on one while its class isn't "clean". Only when no row that it was
//               made of is one that a server can have: a clean one, one with a seq (whatever its class is by now), or a
//               deleted one without local. It goes, for good, when the row turns clean or a pull brings the line; "delete"
//               is unsent then
//
// TWO VIEWERS MERGED. Only the Worker ever makes one line of two. A device keeps every row under the viewer it has it for,
// and reads the rows of one id as one line: those whose viewers lead to the same one through the aliases (store.js, THE ROWS
// OF ONE LINE). So a merge here loses nothing when the app is killed halfway, and guesses nothing about a Delete all that
// this device hasn't heard of. A write goes to one of those rows and has to beat what is on all of them (written, also).
//
// TIMES ON A DEVICE. A clock can be put right at any moment, and two requests never take equally long. So nothing is ever
// turned from server time into the device's or back. A line has three parts, each with a stamp of its own:
//   part       own stamp    in server time     newer than (AFTER)
//   session    editedAt     serverEditedAt     editedAfter     (and start, serverStart; end, serverEnd)
//   opinion    opinionAt    serverOpinionAt    opinionAfter
//   delete     deletedAt    serverDeletedAt    deletedAfter
//   The own stamp is the writer's clock. It is sent as it is and never changed, so one stamp and one writer are one write.
//   The server time is there once the part was accepted or pulled. A write here takes it off again; serverStart stays,
//   whatever is written. A serverStart of 0 (an opinion that never had a session) is none, everywhere.
//   …After, only on a part without a server time: the server time of the write that this one replaces. The Worker stamps
//   the part later than that, however long either request took. Never stored on the Worker, never handed out.
//   Four pure functions keep them, and nothing else should: written (a write on this device), wireLine (what is sent),
//   stamped (the times the Worker gives it) and settled (what the device learns from an answer or a pull).
//   skew is the answer's now - its request's sentAt, of the latest answer (0 before the first). It is a guess, off by what
//   the request took, and by more when the app slept before it read the answer. So it is used only to compare on the device
//   (merges, Delete all, overlaps, countOnce) and never for anything that is sent. A part without a server time counts
//   there as the later of its own stamp + skew and its …After + 1; a start without one as start + skew.
//   Two writes of one device need no guess: its own stamps go up, and an …After tells what it had heard (merge.js).
//   Still wrong, and accepted:
//     a stamp that no server has seen when the clock is put right
//     what is played or rated while a Delete all is on its way can go with it
//     a rating whose upload was on its way at the press of a Delete all, and whose answer got lost, can outlive it (sync.js)
//     a rating whose upload's answer got lost can also outlive another device's delete of that line, when the two clocks are
//     off by different amounts: a delete doesn't say who wrote it, so an own one can look newer than it is (settled)
//     a Delete all pressed where a merge isn't known yet, or that only an earlier server heard of, can leave the other id's
//     lines, on one device or on all. On a new server one that arrives after two lines became one there takes that line, and
//     the rating can be left on one device only
//     two devices merged one viewer into two different ones, and a new server hears the merge first that the one before
//     refused: what was rated on a line that the first server had made of theirs goes with it to the other viewer
//     a request that the device gave up on, and that arrives after its next pull
//     a line that the Worker refuses for a Delete all (BEFORE_DELETE), and that this device takes for a later one, stays here
//     and only here: its clock can have been set back, and then the watch is a real one
//     a rating stays on the device when one of the rows it is read with is 18+ or not known to be clean: it goes to that one.
//     When that one is clean after all, and was merged elsewhere by another device first, the rating goes there with it
//     a like or dislike given again on a deleted line gets the delete's server time + 1. When the delete's request was slow,
//     that can be later than a Delete all pressed seconds after the rating, which then outlives it
//     a clear on a tombstone outlives a Delete all: it names nothing, and which id it was made under isn't known
//
// THE WORKER API: POST /diary, next to /sync (workerTransport().post(PATH, …)), body { v: 1, op, sentAt, … }
//   How the Worker keeps it, and why a pull is the way it is: vera/sync/diary.sql, DiaryStoreSpec.
//   upload        { lines }              -> { results: [{ id, viewer, status, reason?, seq?, line? }], prev, quota: "ok" | "full" }
//                                           status "accepted" | "rejected" (reason: REJECT) | "full" (LINES, PART_LINES) |
//                                           "later": nothing was done with it, because the request had enough to open; send
//                                           it again as it is. The lines of at least one part are always done, so sending
//                                           the rest again comes to an end. Only a line
//                                           that is new to the Worker can be full; a tombstone still goes in until twice
//                                           LINES. A session write to a deleted line is "accepted" and changes nothing. viewer is the id the line was made under,
//                                           merged away or not: that id's own deletedAt is the one it is checked against.
//                                           results[i] answers lines[i]: two lines of one request can have the same id and
//                                           viewer, when a merge isn't heard of here yet.
//                                           line: what the Worker has now, as a pull hands it out, when that isn't what
//                                           stamped() makes of the line that was sent (another device's part won, a delete,
//                                           a merged viewer). prev: the newest seq before this save. When that is the
//                                           device's cursor, the answer has all that a pull would bring, and the cursor goes
//                                           to seq without one (own_save_is_known; store.js, settle)
//   pull          { cursor, upto?, part?, plain? } -> { upto, packs: [pack], part?,
//                                           viewers: [{ viewer, state, stateAt, deletedAt, emptiedSeq, seq }],
//                                           aliases: [{ from, to, seq }],
//                                           markers: [{ viewer, device, name, at, seq }] }
//                                           A pull is a round of requests. The first has only the cursor. Its answer has
//                                           upto, the newest seq at that moment, the lines changed last, and every viewer
//                                           record, alias and marker with a seq past the cursor. While an answer has a part,
//                                           the next request asks { cursor, upto, part } with it and gets more packs, about
//                                           PULL_BYTES an answer; those have no viewers, aliases or markers.
//                                           A pack is a list of copies [{ id, seq, lines }], packed as vera/sync/pack.js packs
//                                           a value (plain: true, from a device that can't unpack: the list itself). A copy is
//                                           every line of one id, whichever viewer it is under, without id and seq. Packs go
//                                           out as they are stored. So they also have copies from before the cursor, and one id
//                                           can come twice, with an older copy; that one always has a lower seq. A copy with a
//                                           seq past upto was changed since, and belongs to the next round, with the record or
//                                           alias it can depend on. newestCopies takes from a round what counts. An id without
//                                           any line left can come too, or not: what went is told by the viewer records.
//                                           Then the device applies the round (store.js, apply) and its cursor becomes upto.
//                                           Is the last answer's seq past upto, it starts the next round. A round that isn't
//                                           finished is dropped: nothing of it was used.
//                                           The order inside a round: first the deletedAt of every viewer record, because a
//                                           line can have been joined from another id since that Delete all
//                                           (deletes_before_lines). Then every emptiedSeq, because a line can have been made
//                                           again under an id that went (emptied_before_lines). Then everything by seq, and
//                                           with one seq aliases, lines, viewers, markers.
//                                           emptiedSeq: the seq of the viewer's last hard delete. It stays after a restore,
//                                           so a device that was away for both still drops what went: that viewer's rows with
//                                           a seq at or before it. A row with a deletedAt leaves its tombstone, and one with
//                                           something unsent stays. An alias needs none: the rows still held under from
//                                           go when the pull is done (store.js, apply)
//   deleteAll     { viewers, at? | serverAt? } -> { deletedAt }  (at: the device's time, for a delete made offline;
//                                           serverAt: the deletedAt another server gave it, taken as it is; deletedAt:
//                                           the time in server time). viewers is the list of ids it was pressed for: the
//                                           viewer and every id this device knew was merged into it, fixed at the press
//                                           and the same on every retry. The Worker adds none: an id merged in later, or
//                                           unknown here, keeps its lines. Each listed id's own deletedAt becomes the
//                                           later of the two, and the lines made under it lose the sessions that started
//                                           at or before `at` and the opinions given until then. A newer opinion on an
//                                           older line stays, as an opinion-only line. To a new server each id goes alone,
//                                           with its own deletedAt as serverAt. A tombstone stays as it is.
//                                           Nothing at all when no listed id's deletedAt becomes later
//   rekeyViewer   { from, to }           -> {}             (idempotent; the alias is kept for later uploads). The alias
//                                           and every line that moved get the seq of this save. Two lines that meet are
//                                           merged (merge.js). Each id keeps its own deletedAt and markers. When two devices merge a pair in opposite directions the
//                                           first one counts: the other device pulls that alias and drops its own
//   hideViewer    { viewer }             -> {}             (soft; the Worker deletes 30 days after it heard of it, so a new
//                                           server starts the 30 days over. Hiding a hidden one again keeps the first time.
//                                           Tombstones stay after that, as they are: they name nothing, and a line
//                                           deleted by hand must not come back with a restored viewer)
//   restoreViewer { viewer }             -> {}             (also after the hard delete: it starts empty then)
//   mark          { viewer, marker, device?, at? | serverAt? } -> { at, first }  (MARKERS; at, serverAt: as above;
//                                           first: this call wrote it). Belongs to the id it was set for: a kept viewer's
//                                           import is done when it and every id merged into it are marked. Sent again
//                                           after a lost answer or to a new server it gets first false, also when this
//                                           device wrote it: nothing may depend on first being true
//   An operation that needs one more alias, record or marker than SIDE_ROWS (a Delete all: than twice that) does nothing and
//   answers { full: true }. The device takes it off its outbox and changes nothing else.
// Every 2xx answer also has { ok: true, v: 1, now, salt, seq }: the server's clock, the account's salt (made on the first
// call), and the newest seq, this save's own included. A salt that differs from the stored one means another server or a
// pruned account: re-hash and send everything again, that is every row held here that wireLine has an answer for (pulled ones
// and tombstones too), each id's deletedAt, the aliases, which viewers are hidden, and the markers. The cursor belongs to the
// old server: it goes back to 0, and the round that brought the new salt isn't applied.
// An operation without a well-formed viewer (or viewers, from and to) is a 400. Any other status is { error } and, like
// a network error, keeps the lines and retries with backoff.
// Times (stamped does all of it for a line): a server time that is sent is taken as it is, at most the Worker's now. Any
// other time is the sender's: later than sentAt counts as sentAt, and it is shifted by (the Worker's now - sentAt), so it is
// never after its now. So sentAt is stamped again on every attempt. A part with an …After gets at least that + 1, and an
// opinion on a line with a deletedAt at least the delete's + 1; those two aren't capped, because the Worker's own clocks
// differ a little.
// The first accepted start of a line is the one that counts. A start later than its sentAt shows a clock that was set back:
// for an id with a deletedAt that session is refused (BEFORE_DELETE), unless the line has a serverStart, sent or accepted.
//
// ALONG WITH /sync. A device syncs anyway when something was watched, so its lines go in that request: an optional
//   diary: { v: 1, salt, cursor, sentAt, lines }     in the body, lines as in an upload, ALONG_LINES at most, or []
//   and in the answer { diary: { v: 1, now, salt, seq, … } }. That alone is the answer to no lines: past the cursor, or with
//   another salt, there is something to pull. With lines it is also either
//     { results, prev, quota }     as an upload's answer. Only when cursor was the newest seq and the salt the account's: then
//                                  the device had pulled everything, as it has to before it sends (sync.js, run)
//     { behind: true }             else, and nothing was kept: pull at /diary, and send the lines after that. An account
//                                  that has no diary yet, too: its salt is "", and the first call to /diary makes one
//   No diary in the answer: a server from before it, or its part of the sync failed. The lines wait; an older server has no
//   /diary either, so nothing is asked there. The Worker saves the sync's own entries first, and a diary never fails a sync.
//
// BRIDGE ANSWERS (vera/stats/api.js, the same names on window.__dxbi.phone). Frozen with the approved mockups; the expected
// answers for their sample diary are vera/test/fixtures/stats-answers.json, and what that can't show is in
// vera/test/stats/answers-rules.test.mjs. null: it failed, and the page offers Try again.
//   title    { id, type, name, poster? }: the title's id, the merged show's for a split series, and then its name, seasons and
//            episodes too, everywhere (shown in series-merge.js). A picture comes from the id; poster is its address when the
//            id isn't "tt…" and it is known by now (gather.js)
//   day      "YYYY-MM-DD" on this device's clock, as a line's day. Times are ms, durations whole seconds
//   count    how often a film was finished, or how many episodes of a show were: a second time counts again. 0: only its
//            time is known (begun and not finished, or an old total)
//   episodes counted as different ones are those with another videoOf (below), never just another season and episode: a
//            split's episode that the merged show doesn't have has neither
//   estimated: true    some of it is from before the diary, an import or an old total, so the page says "about". Of a person:
//            one of the titles is. Left out otherwise, as every "?" field
//   order    equal ones in a list go by name, compared as plain text (a < b, not localeCompare), then by id
//   an opinion's day and year are those of its opinionAt on this device's clock
//   state    { off?, loading?, full? }, each only when true. off: Watch stats is off; what there is still comes along.
//            loading: this device has nothing yet and its first pull isn't done. full: the server refused lines for space
//
//   statsV3({ v: 3, year?, weekStart })    year: a number, or "all"; without it this year. weekStart: 0 Sunday … 6
//     { v: 3, ...state, year, years, since, story?, totals, chart, topTitles, liked, people, genres, decades, habits, dropped }
//     years        this year, and every other one with a line or an old day (legacyDays in summary.js), newest first.
//                  since: the first day of those, or ""
//     story        the year whose December story is ready, on that year's page and on this year's. It can have fewer than ten
//                  slides, and how many isn't known here: the card doesn't say a number
//     totals       { seconds, estimatedSeconds?, films, episodes, streak?, longestStreak }. films and episodes: the counts of
//                  topTitles added up. seconds: the lines and the old days, and what the imports of that year, in
//                  "all" every one, add to them: that is estimatedSeconds. An old title is never added, the old days have its time. So once there are old
//                  days, topTitles and habits don't add up to seconds.
//                  streak, in days, not on a finished year: up to today, or yesterday while today has nothing, also over New
//                  Year. longestStreak: within the year, and never less than streak. A day counts from 60 s, an old one too
//     chart        { days: [{ day, seconds, before }] }, the last 30, oldest first; before: the same date a year earlier.
//                  A finished year: { months: [12 numbers] }. Lines and old days
//     topTitles    [{ ...title, count, seconds, estimated? }], all of them, most seconds first. seconds: its lines and
//                  the longer of its import and its old total, both of that year only (WatchDiarySpec, beforeDiary). Everything below that
//                  is only an id is in here, so the page takes its name from here and leaves out an id that isn't
//     liked        [title], newest first: the last opinion given that year is a like. A title doesn't need a line for it
//     people       { actors, directors }: [{ name, seconds, titles: [id], estimated? }], three each, those with the most
//                  titles first, then most seconds. titles: most seconds first
//     genres       [{ name, seconds, browse?: { type, genre } }], five, most seconds first. A title counts whole for each of
//                  its genres. browse: what a tap opens
//     decades      [{ decade: 1990, films }], oldest first. Films only, each once, finished or not
//     habits       { hours: [24], weekdays: [7], binge?, again }, in seconds, of lines only. weekdays starts at weekStart, and a
//                  line's weekday is its day's. hours: its seconds counted on from its start, as if it was never paused
//       binge      { id, day, episodes, seconds }: the most episodes of one show in one run, 3 or more. A run: its lines of
//                  one day, finished or not, each starting less than 30 minutes after all those before it ended. episodes: the
//                  different ones; seconds: of all its lines. Of equal runs the first
//       again      [id]: films finished more than once, in any year, the last time in this one. Oldest last time first
//     dropped      [{ ...title, last, seconds }] for a film, [{ ...title, last, watched, aired }] for a show, newest first, in
//                  the year of its last line (last: that line's day). seconds: of that line only. watched: how many different
//                  episodes were finished, in any year, the imports too, so one seen three times is one, and no specials.
//                  aired: as in summary.js
//     Imports and old titles count in "all" and in the year they were watched in, when it is known, and only in totals,
//     topTitles, people, genres and decades (and imports in dropped's watched). Never in the chart, a streak or habits.
//   statsHistory({ before? })              before: next of the answer above it. HISTORY_ROWS rows at a time
//     { ...state, rows, days, next }, and without before also { watches, since, imported, hidden }
//     rows         [{ ...title, day, seconds, opinion?, rating, lines }], one per title and day, newest day first, in a day the
//                  one with the latest start first, equal ones by id (a < b). A row is its day and id: the page puts it in place
//                  of one it has. A line that is deleted or comes in can move a row to where the page has been already: after
//                  every change here, and when the tab opens, it asks again from the start. rows can be empty with a next, when
//                  phone.veraKeep took them all: the page keeps asking
//       opinion    the newest one given on these lines, left out when that is a clear: the thumb. rating: the title's own now,
//                  "like", "dislike" or ""; null: it can't have one here (a Kids viewer, or an id that isn't "tt…"), and then
//                  there's no opinion
//       lines      [{ id, season, episode, start, end, seconds, finished }], oldest first; season and episode null for a film, and
//                  for an episode of a split that the merged show doesn't have
//     days         { day: seconds } for the days in rows, the whole day, also when its rows go on in the next answer
//     next         "" when there is no more. Only this file's callers read it as anything but a text to hand back
//     watches      how many lines Delete all would delete: every one with a start, also what the filters leave out
//     imported     [{ ...title, count, seconds }], the imports that no line covers, most seconds first. []: no banner. Not the
//                  old titles: those are Vera's own, and Remove leaves them
//     hidden       [title], the ids in statsHidden, by name, but none that another filter leaves out (api.js): an 18+ title's name
//                  isn't here with 18+ off. One for each show, also when two of its ids are stored.
//                  Only the id is stored: one that nothing here knows has name "" and type "movie",
//                  because phone.veraKeep drops a title without a type and then it could never be shown again. With 18+ off,
//                  and for a Kids viewer, such a one isn't here: nothing can judge it, and its id leads to a picture
//   statsStory({ year })
//     { year, ready, titles, plays, slides }      ready: STORY_MIN_WATCHES lines that year, finished or not, and today from
//                  STORY_FROM of that year to STORY_TO of the next, both days too.
//     titles       [{ ...title, year?, genres? }], each one that was played that year, most seconds first, and the one of "changed".
//                  Not ready: the three lists are empty. As in statsV3 the page leaves out an id that isn't here; the numbers stay
//     plays        [{ id, start, seconds, finished?, season?, episode? }], every line of that year, oldest first: the slides are
//                  drawn out of them
//     slides       in this order; one with nothing to say is left out
//       { kind: "year", watches }                                        how many lines
//       { kind: "hours", seconds }                                       as totals: old days too, so plays can be less
//       { kind: "week", weekday, films, of, odd?: { id, weekday } }      weekday: 0 is Monday, the one with the most finished films
//                                                                        (the first of equals), of all of them; odd: the only one that
//                                                                        was on another day. 5 films or more
//       { kind: "clock", hour, latest: { id, end } }                     hour: the one most lines start in. latest: the line that ended
//                                                                        latest in a night, and a night lasts until five
//       { kind: "top", id, count, seconds }                              as in topTitles
//       { kind: "binge", id, day, start, end, seconds, episodes: [{ season, episode, start }] }     each episode once, its first start
//       { kind: "genres", genres: [{ name, seconds, titles }] }          the page's five; titles: how many
//       { kind: "oldest", id, year }                                     of two finished films or more, when it is 2 years old or older;
//                                                                        of one year the one played last
//       { kind: "changed", id, opinions: [{ day, opinion }, { day, opinion }] }
//                  The last change between like and dislike of one title, the new one given in that year: what it was and what it
//                  became, each with the day it was first given. The same opinion again, or a clear in between, is no change
//                  (WatchDiarySpec, turns): every opinion is saved twice, on the title and on a line. Not for a title whose
//                  newest opinion of that year is a clear. Of more titles the latest change
//       { kind: "left", id, watched, aired, last }                       of dropped's shows the one with the most watched, 2 or more
//       { kind: "actor", name, seconds, count, titles: 5 }               people's first, with 2 titles or more
//       { kind: "director", name, count, titles: 8 }                     of people's the one with the most films, 3 or more; only films
//       { kind: "end", seconds, films, episodes }                        as totals
//   statsDecadeTitles({ decade })
//     { items, seen }                      items: [{ ...title, year }], not seen yet, best rated first. seen: [title],
//                                          that decade's films in "all", most seconds first
//   statsDeleteLine({ ids })               lines, all or none. The page asks when its Undo has gone
//   statsSetOpinion({ id, type, name, kind })                              kind: "like", "dislike", "clearLike", "clearDislike"
//                                          For the whole merged show: a clear also takes a like made on its split (opinions.js)
//   statsHide({ id, type, name, hidden }), statsDeleteAll(), statsRemoveImport()
//                                          hidden true stores id. false takes out every stored id of that show (idsOf in
//                                          series-merge.js): one can be of a split, hidden before it was known to be one
//     { ok, reason? }                      reason: "off" (nothing here can do it), "full" (HIDDEN_TITLES), "failed"
// Titles are only ever in topTitles, liked, dropped, rows, imported, hidden, titles, items and seen, so those are what
// phone.veraKeep judges (VERA_LISTS). That is a second look: vera/stats/api.js filters every answer itself, on every target,
// and before anything is counted.
export const veraDiaryContract = (() => {
  const NUMBERS = Object.freeze({
    LINE_BYTES: 700,                      // as lineBytes counts
    UPLOAD_LINES: 200,
    ALONG_LINES: 20,                      // with a /sync; more go to /diary by themselves
    PULL_BYTES: 1024 * 1024,              // of packs in one answer, unless a single one is larger
    HISTORY_ROWS: 200,
    LINES: 16000,                         // an account. New ones are refused past it; deletes past twice that. While
                                          // a job hasn't reached every part (diary.sql) the count can be too high: then
                                          // new ones go in until twice that too, or a Delete all would leave no room yet
    SIDE_ROWS: 500,                       // aliases, viewer records and markers together; a Delete all: twice that
    PARTS: 32,                            // the Worker's rows for an account's lines (partOf)
    PART_LINES: 1500,                     // … and so many in one: LINES divides over them, but a row can't pass 2 MB
    RECENT_LINES: 60,                     // … and about as many as it keeps by themselves, the ones changed last
    IMPORT_TITLES: 300,                   // per run
    HIDDEN_TITLES: 2000,                  // statsHidden:<viewer>: refuses a new hide; merging two lists may go over it
    POSTER_LOOKUPS: 20,                   // per page open
    META_AT_ONCE: 2,
    META_PER_MINUTE: 30,
    RECLASSIFY_PER_LAUNCH: 20,
    MIN_WATCH_SECONDS: 5 * 60,
    JOIN_MS: 10 * 60 * 1000,              // a retry or restart of the same video continues its line
    GAVE_UP_MS: 7 * 86400000,
    DROPPED_MS: 30 * 86400000,
    HARD_DELETE_MS: 30 * 86400000,        // after hideViewer
    STORY_MIN_WATCHES: 10,
    STORY_FIRST: 2027,                    // the first year with one: 2026 had the diary for its last days only
    STORY_FROM: "12-01",
    STORY_TO: "01-15",
    NAME_CHARS: 100,
    TITLE_ID_BYTES: 80,                   // (as JSON) a line with ids this long still fits LINE_BYTES
    VIDEO_ID_BYTES: 120,
    STUB_CHARS: 300,
    STUBS: 10,
    CAST: 3,
    DIRECTORS: 3,
    GENRES: 3,
  });
  const SOURCES = Object.freeze(["vera", "estimated", "opinion"]);
  const OPINIONS = Object.freeze(["like", "dislike", ""]);
  const CLASSES = Object.freeze(["clean", "adult", "legacy"]);
  // removed: the import was taken away (Remove), so what another device was still adding goes there too. cutover: per device
  const MARKERS = Object.freeze({ IMPORT: "import", REMOVED: "removed", OPINIONS: "opinions", CUTOVER: "cutover" }); // (cutover: The apps don't set it: legacy.js, veraCutover, keeps it with the old stats)
  const VIEWER_STATES = Object.freeze(["hidden", "restored", "deleted"]);
  const OPS = Object.freeze(["upload", "pull", "deleteAll", "rekeyViewer", "hideViewer", "restoreViewer", "mark"]);
  const REJECT = Object.freeze({
    BAD: "bad-line",
    BIG: "too-big",
    NOT_CLEAN: "not-clean",
    BEFORE_DELETE: "before-delete",
    VIEWER_DELETED: "viewer-deleted",
  });
  // Times that are sent beside the device's own (TIMES)
  const SERVER_TIMES = Object.freeze(["serverStart", "serverEditedAt", "serverOpinionAt", "serverDeletedAt"]);
  const AFTER = Object.freeze(["editedAfter", "opinionAfter", "deletedAfter"]);
  const WIRE_FIELDS = Object.freeze([
    "id", "viewer", "titleId", "videoId", "season", "episode", "type", "name", "day", "start", "end", "seconds",
    "duration", "year", "runtime", "cast", "directors", "genres", "finished", "opinion", "opinionAt", "opinionBy",
    "editedAt", "editedBy", "deletedAt", "device", "source", "adult", ...SERVER_TIMES, ...AFTER,
  ]);
  const SERVER_FIELDS = Object.freeze(["seq", "serverEnd", "madeUnder"]); // only handed out
  const DEVICE_FIELDS = Object.freeze(["rawId", "classPending", "streamStubs", "rejected", "unsent", "local"]);
  const UNSENT = Object.freeze(["session", "opinion", "delete"]);
  const OPINION_FIELDS = ["opinion", "opinionAt", "opinionBy", "serverOpinionAt", "opinionAfter"];
  const TOMBSTONE_FIELDS = Object.freeze(["id", "viewer", "deletedAt", "serverDeletedAt", "deletedAfter", ...OPINION_FIELDS]);
  // newerThan: the parts whose stamps a new write of this one has to beat. A delete covers any session, however late
  const PARTS = {
    session: { own: "editedAt", server: "serverEditedAt", after: "editedAfter", by: "editedBy", newerThan: ["session"] },
    opinion: {
      own: "opinionAt", server: "serverOpinionAt", after: "opinionAfter", by: "opinionBy", newerThan: ["opinion", "delete"],
    },
    delete: { own: "deletedAt", server: "serverDeletedAt", after: "deletedAfter", newerThan: ["delete", "opinion"] },
  };

  // Raw ids. There is no parser: title ids hold colons themselves ("kitsu:1").
  const video = (titleId, season, episode) =>
    (season == null || episode == null ? `${titleId}` : `${titleId}:${season}:${episode}`);
  // Which film or episode a line is of. When wireLine leaves the videoId out, this gives the same one without it, but for
  // a line whose ids alone are too long
  const videoOf = (line) => line.videoId || video(line.titleId, line.season, line.episode);
  const rawSession = (device, start, titleId, season, episode) => `${device}:${start}:${video(titleId, season, episode)}`;
  const rawImport = (titleId, season, episode) => `import:${video(titleId, season, episode)}`;
  const rawLegacy = (titleId) => `legacy:${titleId}`;
  const rawOpinion = (titleId) => `opinion:${titleId}`;
  // The new id of a line that was deleted on the server for its class (store.js). No device id has a "-", so it can't be
  // another line's. A second time makes one that only this device can rebuild
  const rawAgain = (raw) => `again-${raw}`;

  // The raw ids a pulled line can have been made from; the one whose opaqueId is the line's id is its rawId.
  const rawIdCandidates = (line) => {
    if (!line || !line.titleId) return [];
    const raws = line.source === "opinion" ? [rawOpinion(line.titleId)]
      : line.source === "estimated" ? [rawImport(line.titleId, line.season, line.episode), rawLegacy(line.titleId)]
        : [rawSession(line.device, line.start, line.titleId, line.season, line.episode)];
    return [...raws, ...raws.map(rawAgain)];
  };

  // An empty salt is allowed: a device that never reached a server uses "" and re-hashes when it gets one.
  const opaqueId = async (salt, raw, subtle = crypto.subtle) => {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(`${salt || ""}${raw}`));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  };

  // The part of the Worker's store that a line is in, by its id. An import goes up sorted by it
  const partOf = (id) => parseInt(id.slice(0, 2), 16) >> 3;

  // The lines of one round of a pull that the device has to apply, by seq: of each id the newest copy past the cursor, as
  // long as it isn't from after the round began
  const newestCopies = (copies, { cursor, upto }) => {
    const newest = new Map();
    for (const copy of copies) {
      if (copy.seq > cursor && copy.seq <= upto && !(newest.get(copy.id)?.seq >= copy.seq)) newest.set(copy.id, copy);
    }
    return [...newest.values()].sort((a, b) => a.seq - b.seq)
      .flatMap(({ id, seq, lines }) => lines.map((line) => ({ ...line, id, seq })));
  };

  const missing = (v) => v == null;
  const isTombstone = (line) => !missing(line.deletedAt) && missing(line.titleId);

  const jsonBytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
  // What counts for LINE_BYTES and the quota: all but the server's times, which are only a few numbers
  const lineBytes = (line) => {
    const counted = Object.entries(line).filter(([key]) => !SERVER_TIMES.includes(key) && !AFTER.includes(key));
    return jsonBytes(Object.fromEntries(counted));
  };
  // What a part's server time is, or else the least that it will be: a write that replaces it has to beat that. 0: nothing
  // is known
  const least = (line, { own, server, after }) => {
    if (missing(line[own])) return 0;
    return line[server] ?? (missing(line[after]) ? 0 : line[after] + 1);
  };

  // What is sent for a stored line: only wire fields, under the id it was made under, and shortened to fit (cast first,
  // then directors, genres, a videoId that the title, season and episode give too, name). An addon's own videoId
  // ("kitsu:1:5" of season 1) stays: without it the line would be of another episode. Only when the line is too long with
  // no name at all, which takes ids of the greatest length, does it go too. null: the line may not leave this
  // device. A deleted line is sent as its tombstone, whatever the row still holds, unless an opinion that may be sent
  // brought it back; a tombstone goes under the row's viewer.
  const wireLine = (line) => {
    if (line.local) return null;
    const clean = line.adult === "clean";
    const gone = !missing(line.deletedAt) && !(clean && line.source === "opinion" && line.titleId && line.opinion);
    if (!gone && !clean) return null;
    const out = {};
    for (const key of gone ? TOMBSTONE_FIELDS : WIRE_FIELDS) if (line[key] != null) out[key] = line[key];
    if (!gone) out.viewer = line.madeUnder || line.viewer;
    else if (out.opinion === "") out.opinionBy = line.opinionBy || line.device;
    else for (const key of OPINION_FIELDS) delete out[key];
    const plain = out.videoId === video(out.titleId, out.season, out.episode);
    for (const key of ["cast", "directors", "genres", ...(plain ? ["videoId"] : [])]) {
      if (lineBytes(out) <= NUMBERS.LINE_BYTES) return out;
      delete out[key];
    }
    const cut = (row) => {
      while (row.name && lineBytes(row) > NUMBERS.LINE_BYTES) row.name = Array.from(row.name).slice(0, -1).join("");
      return row;
    };
    const short = cut({ ...out });
    if (lineBytes(short) <= NUMBERS.LINE_BYTES) return short;
    delete out.videoId;
    return cut(out);
  };

  // The line that was sent, with the times the Worker gives it. `first`: the serverStart it has for that line already. The
  // device calls it too, on the line it sent and with the answer's now, to know the times before the next pull.
  const stamped = (line, { sentAt, now, first = 0 }) => {
    const out = { ...line };
    const turned = (t) => (t ? Math.max(1, Math.min(t, sentAt) + now - sentAt) : 0);
    for (const part of Object.values(PARTS)) {
      const { own, server, after } = part;
      if (missing(line[own])) continue;
      out[server] = missing(line[server]) ? Math.max(turned(line[own]), least(line, part)) : Math.min(line[server], now);
      delete out[after];
    }
    if (!missing(line.deletedAt) && !missing(line.opinion)) {
      out.serverOpinionAt = Math.max(out.serverOpinionAt, out.serverDeletedAt + 1);
    }
    if (isTombstone(line)) return out;
    out.serverStart = first || (line.serverStart ? Math.min(line.serverStart, now) : turned(line.start));
    out.serverEnd = line.start && out.serverStart ? Math.min(now, out.serverStart + line.end - line.start) : 0;
    return out;
  };

  // The own stamp of a write made here at `now`: later than every write it replaces that no server has stamped, also when
  // the clock was set back in between, and never the stamp of the write that is there. also: the other rows that are read as
  // one line with this one.
  const nextStamp = (line, part, now, also = []) => Math.max(now, ...[line, ...also].flatMap((row) =>
    PARTS[part].newerThan.map((other) => {
      const { own, server } = PARTS[other];
      if (missing(row[own])) return 0;
      return missing(row[server]) || (other === part && row[own] === now) ? row[own] + 1 : 0;
    })));

  // The row after a write made on this device, `device`: `fields` (what was written), the part's stamp and writer, its
  // …After, unsent, and no rejected. also, as in nextStamp: the write has to beat what is on those rows too, and they stay
  // as they are. A delete leaves the tombstone, and so does a clear on a row with a deletedAt. An
  // opinion that brings a tombstone back needs all of an opinion-only line in fields; with class "clean" the row loses
  // local, and its delete is sent too. A stamp in fields is kept: one rating on two rows has one stamp (opinions.js).
  const written = (line, part, { now, device, fields = {}, also = [] }) => {
    const { own, server, after, by, newerThan } = PARTS[part];
    const floor = Math.max(...[line, ...also].flatMap((row) => newerThan.map((other) => least(row, PARTS[other]))));
    const cleared = part === "opinion" && !missing(line.deletedAt) && fields.opinion === "";
    const kept = part === "delete" ? ["id", "viewer"] : TOMBSTONE_FIELDS;
    const stays = ([key]) => !(cleared || part === "delete") || [...kept, "rawId", "seq", "local"].includes(key);
    const out = Object.fromEntries(Object.entries(line).filter(stays));
    for (const key of ["rejected", server, after, ...(part === "session" ? ["serverEnd"] : [])]) delete out[key];
    out[own] = nextStamp(line, part, now, also);
    if (floor) out[after] = floor;
    Object.assign(out, fields);
    const shared = out.local && out.adult === "clean";
    if (shared) delete out.local;
    if (by && device === out.device) delete out[by];
    else if (by) out[by] = device;
    out.unsent = part === "delete" ? [part] : [...new Set([...(line.unsent || []), ...(shared ? ["delete"] : []), part])];
    return out;
  };

  // The row once the Worker is known to have `theirs`: a line this device sent, as stamped by its answer, or a pulled one
  // (the answer to an upload can get lost), also one of another viewer that is read as one line with this row: the Worker
  // makes one of them. For each part of theirs:
  //   the row's own write     it is accepted: it gets the server time, and isn't unsent any more
  //   an older one, while a part of the row that has to beat it (newerThan) is still waiting: that part gets its server
  //                           time as …After. What this device wrote is older by its own stamp: nextStamp makes that true
  //                           for all that no server had stamped. What another one wrote is older when the waiting part,
  //                           compared as in TIMES, isn't before it. That is only a guess, but once this device has shown
  //                           its write as the newer one the Worker has to agree, or the two keep different rows for good
  // Waiting: unsent names it. The row's own delete counts for its waiting opinion too. Nothing else of the row changes, and
  // which parts of theirs the row takes is for mergeLines: the …After never changes that, but for a tie, which the waiting
  // part wins.
  const settled = (row, theirs, { device, skew }) => {
    const out = { ...row };
    const writer = (line, by) => line[by] || line.device;
    const raise = (part, floor) => {
      const { server, after } = PARTS[part];
      if (floor && out.unsent?.includes(part) && missing(out[server])) out[after] = Math.max(out[after] || 0, floor);
    };
    const beats = (part, other) => {
      const [{ own }, { own: theirOwn, server, by }] = [PARTS[part], PARTS[other]];
      if (missing(row[own])) return false;
      // A delete doesn't say who wrote it: between two of them either sign will do
      const mine = by ? writer(theirs, by) === device : part === other;
      return (mine && theirs[theirOwn] < row[own])
        || ((!mine || !by) && Math.max(row[own] + skew, least(row, PARTS[part])) >= theirs[server]);
    };
    for (const [part, { own, server, after, by }] of Object.entries(PARTS)) {
      if (missing(theirs[own]) || missing(theirs[server])) continue;
      if (row[own] === theirs[own] && (!by || writer(row, by) === writer(theirs, by))) {
        out[server] = theirs[server];
        delete out[after];
        if (part === "session") out.serverEnd = theirs.serverEnd;
        if (out.unsent) out.unsent = out.unsent.filter((one) => one !== part);
      } else {
        for (const mine of UNSENT) if (PARTS[mine].newerThan.includes(part) && beats(mine, part)) raise(mine, theirs[server]);
      }
    }
    if (out.unsent && !out.unsent.length) delete out.unsent;
    raise("opinion", least(out, PARTS.delete));
    if (!isTombstone(row) && !row.serverStart && theirs.serverStart) out.serverStart = theirs.serverStart;
    return out;
  };

  // Numbers and ids have a longest form, so the longest line there can be is known to fit
  const whole = (n, max = 9999999999999) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  const amount = (n) => whole(n, 99999999);
  const text = (s, max) => typeof s === "string" && s.length <= max;
  const fits = (s, max) => typeof s === "string" && s !== "" && jsonBytes(s) - 2 <= max;
  const names = (list, max) => Array.isArray(list) && list.length <= max && list.every((s) => text(s, 100) && s !== "");
  const deviceId = (s) => typeof s === "string" && /^[a-z0-9]{1,16}$/.test(s);
  const viewerId = (s) => typeof s === "string" && /^[\w-]{1,40}$/.test(s);
  const stubs = (list) => Array.isArray(list) && list.length <= NUMBERS.STUBS && list.every((stub) =>
    stub && text(stub.text, NUMBERS.STUB_CHARS) && (missing(stub.cut) || typeof stub.cut === "boolean"));
  const unsent = (list) =>
    Array.isArray(list) && new Set(list).size === list.length && list.every((part) => UNSENT.includes(part));
  const day = (s) => s === "" || (typeof s === "string" && /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(s));

  const shaped = (l) => {
    if (typeof l.id !== "string" || !/^[0-9a-f]{64}$/.test(l.id) || !viewerId(l.viewer)) return false;
    if ((!missing(l.madeUnder) && !viewerId(l.madeUnder)) || (!missing(l.deletedAt) && !whole(l.deletedAt))) return false;
    if (!missing(l.opinionBy) && !deviceId(l.opinionBy)) return false;
    if (missing(l.opinion) !== missing(l.opinionAt)) return false;
    if (!missing(l.opinion) && (!OPINIONS.includes(l.opinion) || !whole(l.opinionAt))) return false;
    // A time of the server's, or what a part is newer than, belongs to a part that is there, and never both
    for (const { own, server, after } of Object.values(PARTS)) {
      const given = [server, after].filter((key) => !missing(l[key]));
      if (given.length > (missing(l[own]) ? 0 : 1) || !given.every((key) => whole(l[key]))) return false;
    }
    for (const key of ["serverStart", "serverEnd"]) if (!missing(l[key]) && !whole(l[key])) return false;
    if (!missing(l.local) && l.local !== true) return false;
    if (isTombstone(l)) {
      return !l.opinion && missing(l.opinion) === missing(l.opinionBy) && missing(l.madeUnder) && missing(l.serverEnd)
        && WIRE_FIELDS.every((key) => missing(l[key]) || TOMBSTONE_FIELDS.includes(key));
    }
    if (l.local && (missing(l.deletedAt) || l.adult === "clean")) return false;
    if (!CLASSES.includes(l.adult) || !deviceId(l.device) || !SOURCES.includes(l.source)) return false;
    if (!missing(l.editedBy) && !deviceId(l.editedBy)) return false;
    if (!missing(l.deletedAt) && !(l.source === "opinion" && l.opinion)) return false;
    if (!whole(l.editedAt)) return false;
    if (!fits(l.titleId, NUMBERS.TITLE_ID_BYTES) || !fits(l.type, 20)) return false;
    if (Array.from(typeof l.name === "string" ? l.name : "").length > NUMBERS.NAME_CHARS || typeof l.name !== "string") return false;
    if (!missing(l.videoId) && !fits(l.videoId, NUMBERS.VIDEO_ID_BYTES)) return false;
    if (missing(l.season) !== missing(l.episode)) return false;
    if (!missing(l.season) && !(amount(l.season) && amount(l.episode))) return false;
    if (!day(l.day) || !whole(l.start) || !whole(l.end) || l.end < l.start || !amount(l.seconds)) return false;
    if (typeof l.finished !== "boolean") return false;
    for (const key of ["duration", "year", "runtime"]) if (!missing(l[key]) && !amount(l[key])) return false;
    if (!missing(l.cast) && !names(l.cast, NUMBERS.CAST)) return false;
    if (!missing(l.directors) && !names(l.directors, NUMBERS.DIRECTORS)) return false;
    if (!missing(l.genres) && !names(l.genres, NUMBERS.GENRES)) return false;
    // A session has a start and a day; a line that only carries an opinion must carry one
    if (l.source === "vera") return l.start > 0 && l.day !== "";
    return l.source !== "opinion" || !missing(l.opinion);
  };

  // { ok: true } or { ok: false, reason } (REJECT). `upload`: the Worker's reading of a line it was sent, which also
  // refuses fields that must not leave a device, SERVER_FIELDS and any class but "clean" (a tombstone has none).
  const validateLine = (line, { upload = false } = {}) => {
    const no = (reason) => ({ ok: false, reason });
    if (!line || typeof line !== "object" || Array.isArray(line)) return no(REJECT.BAD);
    const known = upload ? WIRE_FIELDS : [...WIRE_FIELDS, ...SERVER_FIELDS, ...DEVICE_FIELDS];
    if (!Object.keys(line).every((key) => known.includes(key))) return no(REJECT.BAD);
    if (!missing(line.streamStubs) && !stubs(line.streamStubs)) return no(REJECT.BAD);
    if (!missing(line.unsent) && !unsent(line.unsent)) return no(REJECT.BAD);
    if (line.unsent?.includes("session") && (isTombstone(line) || line.source === "opinion")) return no(REJECT.BAD);
    if (!shaped(line)) return no(REJECT.BAD);
    if (upload && !isTombstone(line) && line.adult !== "clean") return no(REJECT.NOT_CLEAN);
    if (upload && lineBytes(line) > NUMBERS.LINE_BYTES) return no(REJECT.BIG);
    return { ok: true };
  };

  return Object.freeze({
    VERSION: 1, PATH: "/diary", NUMBERS, SOURCES, OPINIONS, CLASSES, MARKERS, VIEWER_STATES, OPS, REJECT,
    WIRE_FIELDS, SERVER_TIMES, AFTER, SERVER_FIELDS, DEVICE_FIELDS, TOMBSTONE_FIELDS, UNSENT,
    videoOf, rawSession, rawImport, rawLegacy, rawOpinion, rawAgain, rawIdCandidates, opaqueId, partOf, newestCopies,
    isTombstone, lineBytes, wireLine, validateLine, stamped, nextStamp, written, settled,
  });
})();
