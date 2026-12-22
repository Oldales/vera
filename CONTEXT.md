# Vera

Vera is a cross-platform Stremio client and discovery ecosystem spanning Windows desktop, Android phone, Android TV, iOS, and supporting cloud services for multi-viewer sync, setup sharing, and multi-database media discovery.

## Language

### Identity & Viewers

**Account**:
A Stremio account holding shared library items, addons, credentials, and one or more Viewers.
_Avoid_: User, Login

**Viewer**:
A person watching under a Stremio Account who owns their own watch history, ratings, taste, hidden titles, and content restrictions.
_Avoid_: Profile, User

**Kids Restriction**:
A Viewer's fail-closed age ceiling and safety policy that determines which Titles are eligible to appear in discovery, shelves, and playback.
_Avoid_: Parental mode, Child filter

**Account Session**:
The active signed-in Account identity paired with a monotonic switch epoch that isolates one sign-in's state and requests from any earlier or later sign-in.
_Avoid_: Auth state, Login context

### Catalog & Franchises

**Title**:
A movie or series entry in Vera's catalog, identified canonically across external media databases.
_Avoid_: Media item, Meta, Catalog entry

**Franchise**:
A canonical multi-title group in the catalog graph uniting related entries across sources and anchored to an Anchor title.
_Avoid_: Series group, Collection (for the canonical graph entity)

**Anchor**:
The canonical root Title representing a Franchise, typically its earliest chronological entry.
_Avoid_: Root title, Parent title

**Collection**:
Either the UI shelf displaying a windowed view of a Franchise on a Title page, or a raw TMDB movie-collection input before franchise unification.
_Avoid_: Franchise (for the UI shelf or raw TMDB input)

**Catalog Layer 1**:
The structured D1 catalog and browse/filter index storing multi-database ratings, genres, subgenres, and audience-safety flags.
_Avoid_: Primary DB, Metadata table

**Catalog Layer 2**:
The precomputed cross-DB neighbor shards and Title prefill blobs stored in R2 for similarity lookup and fast Title-page hydration.
_Avoid_: Similarity cache, Related cache

**Catalog Layer 3**:
The EmbeddingGemma 2 vector search index backed by Vectorize and R2 for natural-language Mood search and Viewer taste retrieval.
_Avoid_: AI search, Vibe index

**Hidden Gem**:
A high-rated, non-mainstream catalog Title with corroborated multi-database agreement, minimum release age, and no prequel or follow-up lineage.
_Avoid_: Underrated title, Deep cut

**Subgenre**:
A curated thematic label from Vera's fixed taxonomy assigned to Titles from verified tag and keyword evidence.
_Avoid_: Micro-genre, Free tag

**Source Pin**:
The binding of a Browse grid to the single catalog backend resolved on its first page so later pages never silently switch backends.
_Avoid_: Backend lock, Sticky source

### Recommendations & Moods

**Mood**:
A built-in or custom discovery preset combining genre, subgenre, keyword, runtime, and exclusion rules for a specific viewing vibe.
_Avoid_: Vibe, Filter pack

**Mood Lens**:
One media-specific query slice inside a Mood that retrieves candidates for a particular facet of that Mood.
_Avoid_: Sub-query, Mood rule

**Signal**:
A Viewer's explicit reaction (like, dislike, or clear) or passive interaction (impression, dwell, dismissal, trailer view, search open, or early bounce) recorded against a Title.
_Avoid_: Event, Telemetry, Feedback

**Taste Profile**:
A Viewer's multi-interest preference model derived from watched history and Signals, capturing distinct interest clusters and negative contrast.
_Avoid_: User vector, Affinity map

**Billboard**:
The featured hero carousel on the Home screen ranked for the active Viewer.
_Avoid_: Hero banner, Spotlight

**More Like This**:
The Title-page shelf of similar Titles recommended for the active Viewer, strictly disjoint from the Title's Collection shelf.
_Avoid_: Related titles, Similar shelf

### Playback & Watch Party

**Quick Play**:
Automatic stream selection for a Title or episode that picks the best playable stream while avoiding uncached downloads and cinema recordings.
_Avoid_: Auto-play, Smart pick

**Route Health**:
A Viewer's per-Title record of a remembered playable stream route along with permanent and transient failed routes to skip on resume or fallback.
_Avoid_: Stream cache, Link history

**Watch Party**:
A synchronized multi-peer viewing session bound to a shared playback timeline where participants watch the same Title together.
_Avoid_: Group watch, Sync room

**Host**:
The Watch Party participant authorized to lead the shared timeline and playback controls, including a deterministic stand-in when the creator is absent.
_Avoid_: Room owner, Leader

**Guest**:
A Watch Party participant following the Host's timeline whose open player remains undisturbed while party lookups resolve underneath.
_Avoid_: Member, Follower, Listener

### Sync & Share

**Key Vault**:
The client-encrypted envelope protecting an Account's synced API keys with a local recovery key that is never uploaded to the sync service.
_Avoid_: Secret store, Credential sync

**Share Bundle**:
An Account's shareable setup snapshot—addons, and optionally Home layout, settings, and consented shareable API keys—offered to another Account via a one-time invitation code.
_Avoid_: Config export, Setup backup

**Share Link**:
An active relationship between an owner Account and a member Account that tracks borrowed addons and whether ongoing setup updates stay synchronized.
_Avoid_: Subscription, Invite

**Problem Log**:
A redacted, Account-scoped diagnostic stream of automatic errors, crash records, hourly operation timings, and user-submitted reports.
_Avoid_: Error log, Telemetry dump

### Watch Stats

**Diary**:
A Viewer's record of what they watched, one Line per viewing session, kept on the device and, with cloud sync on, on the sync service.
_Avoid_: Watch history, Log

**Line**:
One entry of the Diary: a single viewing session of a movie or episode, or an entry that only carries an Opinion.
_Avoid_: Row, Record, Event

**Opinion**:
The like or dislike a Viewer had for a Title at one watch, kept on that Line and on the Title's own entry, which stays when the Line is deleted; the Title's current rating is the newest one.
_Avoid_: Rating, Score, Vote

**Estimated**:
A Line made from the library or from old watch stats instead of a recorded session, labelled as such wherever it is shown.
_Avoid_: Imported, Guessed

**Dropped**:
A movie never finished and not resumed within a week, or a show with no Line for 30 days and an unwatched episode that has been out for at least 30 days.
_Avoid_: Abandoned, Unwatched

**Hide from stats**:
A Viewer's choice to leave a Title out of their stats, future Lines included, without deleting its Lines (`statsHidden`).
_Avoid_: Delete, Hide title
