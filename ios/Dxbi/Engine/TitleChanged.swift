import Foundation

/**
 * Snapshot of the viewer + account session when a title or 18+ change begins.
 * Checked on apply and on rollback so a late answer or failed save never touches another viewer's lanes.
 */
struct TitleViewerStamp: Equatable {
    let viewerId: String?
    let viewerTag: String?
    let signOutSeq: Int
}

/**
 * Rollback handle for a cross-lane title or 18+ change. Calling `undo()` restores every lane's kept state and
 * notifies `VeraShared` only if the same viewer and account session are still active.
 */
@MainActor
struct TitleChangeUndo {
    private let revert: @MainActor () -> Bool
    private let back: @MainActor () -> Bool

    fileprivate init(_ revert: @escaping @MainActor () -> Void) {
        self.revert = { revert(); return true }
        back = self.revert
    }

    fileprivate init(_ order: TitleChangeOrder, _ key: String, _ revert: @escaping @MainActor () -> Void) {
        let change = order.begin(key)
        self.revert = { order.undo(change, revert) }
        back = { order.takenBack(change, revert) }
    }

    /** Saving it failed. False when the title was changed again since: that newer change stays */
    @discardableResult
    func undo() -> Bool { revert() }

    /** It was saved, and the page has just taken it back (a toast's Undo). False when it was changed again since: nothing is done then */
    func takenBack() -> Bool { back() }
}

/**
 * Which change of a title is the newest, for each kind (watched, My List, hidden): a save can fail after a later one was
 * made, and that one stays as it is. When the later one fails too, both go.
 */
@MainActor
final class TitleChangeOrder {
    struct Change {
        fileprivate let key: String
        fileprivate let number: Int
        /** The one it was made over */
        fileprivate let over: Int?
    }

    private var count = 0
    private var newest: [String: Int] = [:]
    /** Failed under a newer one, by number */
    private var failed: [Int: (change: Change, revert: @MainActor () -> Void)] = [:]

    func begin(_ key: String) -> Change {
        count += 1
        let change = Change(key: key, number: count, over: newest[key])
        newest[key] = count
        return change
    }

    func undo(_ change: Change, _ revert: @escaping @MainActor () -> Void) -> Bool {
        guard newest[change.key] == change.number else {
            failed[change.number] = (change, revert)
            return false
        }
        revert()
        newest[change.key] = change.over
        if let over = change.over, let under = failed.removeValue(forKey: over) { _ = undo(under.change, under.revert) }
        return true
    }

    /** It stays the newest: what it was made over doesn't count any more, whether or not that was saved */
    func takenBack(_ change: Change, _ revert: @MainActor () -> Void) -> Bool {
        guard newest[change.key] == change.number else { return false }
        revert()
        return true
    }
}

/**
 * Single place for cross-lane title and 18+ changes: watched, My List, hidden/shown again, and 18+ on/off.
 * Every lane's action calls through here so Home, Title, Library, Search, and `VeraShared` stay in sync for the
 * active viewer only, and roll back together when saving fails.
 */
extension Stremio {
    func titleViewerStamp() -> TitleViewerStamp {
        TitleViewerStamp(
            viewerId: viewer?.id,
            viewerTag: veraTag(viewer) ?? veraCacheViewer,
            signOutSeq: veraSignOutSeq
        )
    }

    func sameTitleViewer(_ stamp: TitleViewerStamp) -> Bool {
        stamp.signOutSeq == veraSignOutSeq
            && stamp.viewerId == viewer?.id
            && stamp.viewerTag == (veraTag(viewer) ?? veraCacheViewer)
    }

    private func matchesTitleViewer(_ who: String?, stamp: TitleViewerStamp) -> Bool {
        guard sameTitleViewer(stamp) else { return false }
        return viewer?.id == who
    }

    private func matchesLibraryEntry(_ entry: LibraryItem, type: String, id: String) -> Bool {
        entry.id == id && (type.isEmpty || entry.type == type)
    }

    private func persistLibrarySnapshot(_ list: [LibraryItem]) {
        if libraryLane.allVerified, let whoTag = veraTag(viewer), !(viewer?.kids ?? kidsNow) {
            LibraryLane.saveCached(list, account: libraryAccountKey, viewerTag: whoTag, defaults: cache)
        } else {
            LibraryLane.clearCached(defaults: cache)
        }
    }

    /** Marks [title] watched or unwatched across Home, Library, Search (via Home overrides), and `VeraShared`. */
    @discardableResult
    func noteTitleWatched(
        _ title: Title,
        watched: Bool,
        for who: String?,
        stamp: TitleViewerStamp? = nil,
        shared: VeraShared = .shared
    ) -> TitleChangeUndo? {
        let expected = stamp ?? titleViewerStamp()
        guard matchesTitleViewer(who, stamp: expected), !title.id.isEmpty else { return nil }
        libraryLane.titleChanged()

        let key = HomeTitleFilter.key(title)
        let prevHomeWatched = homeLane.watchedOverrides[key]
        homeLane.watchedOverrides[key] = watched
        homeLane.markChanged(title.id)

        var prevAll: (id: String, type: String, watched: Bool, started: Bool, progress: Double)?
        if var list = libraryLane.all, let idx = list.firstIndex(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }) {
            let entry = list[idx]
            prevAll = (entry.id, entry.type, entry.watched, entry.started, entry.progress)
            list[idx].watched = watched
            if watched { list[idx].started = false; list[idx].progress = 0 }
            libraryLane.all = list
            persistLibrarySnapshot(list)
        } else if libraryLane.all == nil {
            LibraryLane.clearCached(defaults: cache)
        }

        var prevMatch: (id: String, type: String, watched: Bool, started: Bool, progress: Double)?
        if var matches = libraryLane.searchMatches, let idx = matches.firstIndex(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }) {
            let entry = matches[idx]
            prevMatch = (entry.id, entry.type, entry.watched, entry.started, entry.progress)
            matches[idx].watched = watched
            if watched { matches[idx].started = false; matches[idx].progress = 0 }
            libraryLane.searchMatches = matches
        }

        shared.watched(title.type, title.id, watched)

        return TitleChangeUndo(homeLane.changeOrder, "watched|\(key)") { [weak self] in
            guard let self, self.sameTitleViewer(expected) else { return }
            self.libraryLane.titleChanged()
            if let prevHomeWatched {
                self.homeLane.watchedOverrides[key] = prevHomeWatched
            } else {
                self.homeLane.watchedOverrides.removeValue(forKey: key)
            }
            if let prevAll, var list = self.libraryLane.all,
               let idx = list.firstIndex(where: { $0.id == prevAll.id && $0.type == prevAll.type }) {
                list[idx].watched = prevAll.watched
                list[idx].started = prevAll.started
                list[idx].progress = prevAll.progress
                self.libraryLane.all = list
                self.persistLibrarySnapshot(list)
            } else if self.libraryLane.all == nil {
                LibraryLane.clearCached(defaults: self.cache)
            }
            if let prevMatch, var matches = self.libraryLane.searchMatches,
               let idx = matches.firstIndex(where: { $0.id == prevMatch.id && $0.type == prevMatch.type }) {
                matches[idx].watched = prevMatch.watched
                matches[idx].started = prevMatch.started
                matches[idx].progress = prevMatch.progress
                self.libraryLane.searchMatches = matches
            }
            let restored = prevHomeWatched ?? prevAll?.watched ?? !watched
            shared.watched(title.type, title.id, restored)
        }
    }

    /** Adds or removes [title] from My List across Home, Billboard, and Library (in memory + disk cache). */
    @discardableResult
    func noteTitleInList(
        _ title: Title,
        inList: Bool,
        for who: String?,
        stamp: TitleViewerStamp? = nil
    ) -> TitleChangeUndo? {
        let expected = stamp ?? titleViewerStamp()
        guard matchesTitleViewer(who, stamp: expected), !title.id.isEmpty else { return nil }
        libraryLane.titleChanged()

        let key = HomeTitleFilter.key(title)
        let prevHomeList = homeLane.libraryOverrides[key]
        homeLane.libraryOverrides[key] = inList
        homeLane.markChanged(title.id)

        var prevBillboard: (id: String, type: String, inLibrary: Bool)?
        if let idx = billboard.firstIndex(where: { $0.id == title.id && (title.type.isEmpty || $0.type == title.type) }) {
            prevBillboard = (billboard[idx].id, billboard[idx].type, billboard[idx].inLibrary)
            billboard[idx].inLibrary = inList
        }

        var insertedInAll = false
        var removedFromAll: (index: Int, item: LibraryItem)?
        var insertedInMatches = false
        var removedFromMatches: (index: Int, item: LibraryItem)?

        if inList {
            var newItem = LibraryItem(title)
            newItem.added = Int64(Date().timeIntervalSince1970 * 1000)
            newItem.isAdult = LibrarySafety.isAdult(["id": title.id, "type": title.type, "name": title.name, "genres": title.genres])
            if let overriddenWatched = homeLane.watchedOverrides[key] {
                newItem.watched = overriddenWatched
            }
            let kids = viewer?.kids ?? kidsNow
            let allowAdult = !kids && (profilesLane.adultOn ?? homeLane.rules?.adultContent ?? false)
            let mayInsert = !LibrarySafety.filterAdult([newItem], allowAdult: allowAdult, kids: kids).isEmpty
            if var list = libraryLane.all {
                if mayInsert, !list.contains(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }) {
                    list.insert(newItem, at: 0)
                    libraryLane.all = list
                    persistLibrarySnapshot(list)
                    insertedInAll = true
                }
            } else {
                LibraryLane.clearCached(defaults: cache)
            }
            if mayInsert, let q = libraryLane.searchQuery, !q.isEmpty, var matches = libraryLane.searchMatches,
               !matches.contains(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }),
               !LibrarySearchMatch.filter([newItem], query: q).isEmpty {
                matches.insert(newItem, at: 0)
                libraryLane.searchMatches = matches
                insertedInMatches = true
            }
        } else {
            if var list = libraryLane.all {
                if let idx = list.firstIndex(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }) {
                    removedFromAll = (idx, list.remove(at: idx))
                    libraryLane.all = list
                    persistLibrarySnapshot(list)
                }
            } else {
                LibraryLane.clearCached(defaults: cache)
            }
            if var matches = libraryLane.searchMatches,
               let idx = matches.firstIndex(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }) {
                removedFromMatches = (idx, matches.remove(at: idx))
                libraryLane.searchMatches = matches
            }
        }

        return TitleChangeUndo(homeLane.changeOrder, "list|\(key)") { [weak self] in
            guard let self, self.sameTitleViewer(expected) else { return }
            self.libraryLane.titleChanged()
            if let prevHomeList {
                self.homeLane.libraryOverrides[key] = prevHomeList
            } else {
                self.homeLane.libraryOverrides.removeValue(forKey: key)
            }
            if let prevBillboard,
               let idx = self.billboard.firstIndex(where: { $0.id == prevBillboard.id && $0.type == prevBillboard.type }) {
                self.billboard[idx].inLibrary = prevBillboard.inLibrary
            }
            if insertedInAll, var list = self.libraryLane.all {
                list.removeAll { self.matchesLibraryEntry($0, type: title.type, id: title.id) }
                self.libraryLane.all = list
                self.persistLibrarySnapshot(list)
            } else if let removed = removedFromAll, var list = self.libraryLane.all,
                      !list.contains(where: { $0.id == removed.item.id && $0.type == removed.item.type }) {
                list.insert(removed.item, at: min(removed.index, list.count))
                self.libraryLane.all = list
                self.persistLibrarySnapshot(list)
            } else if self.libraryLane.all == nil {
                LibraryLane.clearCached(defaults: self.cache)
            }
            if insertedInMatches, var matches = self.libraryLane.searchMatches {
                matches.removeAll { self.matchesLibraryEntry($0, type: title.type, id: title.id) }
                self.libraryLane.searchMatches = matches
            } else if let removed = removedFromMatches, var matches = self.libraryLane.searchMatches,
                      !matches.contains(where: { $0.id == removed.item.id && $0.type == removed.item.type }) {
                matches.insert(removed.item, at: min(removed.index, matches.count))
                self.libraryLane.searchMatches = matches
            }
        }
    }

    /** Hides or unhides [title] across Home, Title, Library, Search, and `VeraShared`. */
    @discardableResult
    func noteTitleHidden(
        _ title: Title,
        hidden: Bool,
        for who: String?,
        stamp: TitleViewerStamp? = nil,
        shared: VeraShared = .shared
    ) -> TitleChangeUndo? {
        let expected = stamp ?? titleViewerStamp()
        guard matchesTitleViewer(who, stamp: expected), !title.id.isEmpty else { return nil }
        libraryLane.titleChanged()

        let key = HomeTitleFilter.key(title)
        let wasGone = homeLane.gone.contains(key)
        let wasRulesHidden = homeLane.rules?.hidden.contains(key)
        let wasTitleHidden = titleLane.hidden.contains(title.id)

        if hidden {
            homeLane.gone.insert(key)
            if var rules = homeLane.rules {
                rules.hidden.insert(key)
                homeLane.rules = rules
            }
        } else {
            homeLane.gone.remove(key)
            if var rules = homeLane.rules {
                rules.hidden.remove(key)
                homeLane.rules = rules
            }
        }
        titleLane.hide(title.id, hidden)

        var removedFromAll: (index: Int, item: LibraryItem)?
        var removedFromMatches: (index: Int, item: LibraryItem)?
        if hidden {
            if var list = libraryLane.all {
                if let idx = list.firstIndex(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }) {
                    removedFromAll = (idx, list.remove(at: idx))
                    libraryLane.all = list
                    persistLibrarySnapshot(list)
                }
            } else {
                LibraryLane.clearCached(defaults: cache)
            }
            if var matches = libraryLane.searchMatches,
               let idx = matches.firstIndex(where: { matchesLibraryEntry($0, type: title.type, id: title.id) }) {
                removedFromMatches = (idx, matches.remove(at: idx))
                libraryLane.searchMatches = matches
            }
        } else {
            // Unhiding a title may restore an item to My List: drop cached Library snapshot so next load refreshes
            LibraryLane.clearCached(defaults: cache)
        }

        shared.moodsChanged()

        return TitleChangeUndo(homeLane.changeOrder, "hidden|\(key)") { [weak self] in
            guard let self, self.sameTitleViewer(expected) else { return }
            self.libraryLane.titleChanged()
            if wasGone { self.homeLane.gone.insert(key) } else { self.homeLane.gone.remove(key) }
            if let wasRulesHidden, var rules = self.homeLane.rules {
                if wasRulesHidden { rules.hidden.insert(key) } else { rules.hidden.remove(key) }
                self.homeLane.rules = rules
            }
            self.titleLane.hide(title.id, wasTitleHidden)
            if let removed = removedFromAll, var list = self.libraryLane.all,
               !list.contains(where: { $0.id == removed.item.id && $0.type == removed.item.type }) {
                list.insert(removed.item, at: min(removed.index, list.count))
                self.libraryLane.all = list
                self.persistLibrarySnapshot(list)
            } else if self.libraryLane.all == nil {
                LibraryLane.clearCached(defaults: self.cache)
            }
            if let removed = removedFromMatches, var matches = self.libraryLane.searchMatches,
               !matches.contains(where: { $0.id == removed.item.id && $0.type == removed.item.type }) {
                matches.insert(removed.item, at: min(removed.index, matches.count))
                self.libraryLane.searchMatches = matches
            }
            shared.moodsChanged()
        }
    }

    /** Applies an 18+ opt-in change across Profiles, Home, Library, and `VeraShared` (dropping cached rows/grids). */
    @discardableResult
    func noteAdultContentChanged(
        _ on: Bool,
        for who: String?,
        stamp: TitleViewerStamp? = nil,
        shared: VeraShared = .shared
    ) -> TitleChangeUndo? {
        let expected = stamp ?? titleViewerStamp()
        guard matchesTitleViewer(who, stamp: expected) else { return nil }

        let prevAdultOn = profilesLane.adultOn
        let prevRulesAdult = homeLane.rules?.adultContent

        profilesLane.adultOn = on
        if var rules = homeLane.rules {
            rules.adultContent = on
            homeLane.rules = rules
        }
        homeLane.allowedIds = nil
        homeLane.allowedLimits = nil
        forgetSavedHomeRows()
        for key in ["x.billboard", "x.billboardViewer", "x.homeRules"] {
            cache.removeObject(forKey: key)
        }
        libraryLane.dropTitles()
        LibraryLane.clearCached(defaults: cache)
        shared.moodsChanged()
        searchLane.dropPosters()

        return TitleChangeUndo { [weak self] in
            guard let self, self.sameTitleViewer(expected) else { return }
            self.profilesLane.adultOn = prevAdultOn
            if let prevRulesAdult, var rules = self.homeLane.rules {
                rules.adultContent = prevRulesAdult
                self.homeLane.rules = rules
            }
            self.homeLane.allowedIds = nil
            self.homeLane.allowedLimits = nil
            self.libraryLane.dropTitles()
            LibraryLane.clearCached(defaults: self.cache)
            shared.moodsChanged()
            self.searchLane.dropPosters()
        }
    }
}
