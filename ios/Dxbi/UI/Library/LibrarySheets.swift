import SwiftUI

// Library's sheets: Filter / Sort / Group, Add to categories, Edit categories, and New / Rename category.

/** Tri-state box: off (empty), only (ivory check), hidden (danger minus) */
struct LibraryTriBox: View {
    var state: Int

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.small)
        ZStack {
            if state == 1 {
                shape.fill(Dx.ivory)
                Image(systemName: "checkmark")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Dx.ink)
            } else if state == -1 {
                shape.fill(Dx.danger.opacity(0.18))
                shape.strokeBorder(Dx.danger, lineWidth: 1.5)
                Image(systemName: "minus")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Dx.danger)
            } else {
                shape.strokeBorder(Dx.borderStrong, lineWidth: 1.5)
            }
        }
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }
}

// MARK: - Filter / Sort / Group sheet

struct LibraryFilterSheet: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var tab: Int
    var choice: LibraryChoice
    var counts: [LibraryFilterKey: Int]
    var hasCategories: Bool
    var onChoose: (LibraryChoice) -> Void
    var onEditCategories: () -> Void

    var body: some View {
        VeraSheet(title: "Library", detents: [.medium, .large]) {
            VStack(spacing: 0) {
                tabBar
                Divider().overlay(Dx.hairline)
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        switch tab {
                        case 1: sortTab
                        case 2: groupTab
                        default: filterTab
                        }
                    }
                    .padding(.vertical, VeraSpace.sm)
                    .padding(.bottom, VeraSpace.xxl)
                }
            }
        }
    }

    private var tabBar: some View {
        let labels = [
            choice.count > 0 ? "Filter · \(choice.count)" : "Filter",
            "Sort",
            "Group",
        ]
        return HStack(spacing: 0) {
            ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                let selected = tab == index
                Button {
                    VeraHaptics.tick()
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                        tab = index
                    }
                } label: {
                    VStack(spacing: VeraSpace.sm) {
                        Text(label)
                            .veraFont(.label)
                            .foregroundStyle(selected ? Dx.ivory : Dx.muted)
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                        Capsule()
                            .fill(selected ? Dx.accent : Color.clear)
                            .frame(width: 44, height: 3)
                    }
                    .frame(maxWidth: .infinity, minHeight: VeraSize.button)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))
                .accessibilityAddTraits(selected ? [.isSelected] : [])
            }
        }
        .padding(.horizontal, VeraSpace.sm)
    }

    private var filterTab: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(choice.active) { key in
                let state = choice.state(for: key)
                let count = counts[key] ?? 0
                let dim = LibraryFilterKey.isDimmed(state: state, count: count)
                Button {
                    VeraHaptics.tick()
                    onChoose(choice.withFilter(key, LibraryFilterKey.nextState(state)))
                } label: {
                    HStack(spacing: VeraSpace.lg) {
                        LibraryTriBox(state: state)
                        VStack(alignment: .leading, spacing: VeraSpace.hair) {
                            Text(key.label)
                                .veraFont(.body)
                                .foregroundStyle(Dx.text)
                            if let subtitle = key.subtitle {
                                Text(subtitle)
                                    .veraFont(.meta)
                                    .foregroundStyle(Dx.muted)
                            }
                        }
                        Spacer(minLength: VeraSpace.sm)
                        Text(filterValueLabel(state: state, count: count))
                            .veraFont(state == 0 ? .meta : .label)
                            .foregroundStyle(state == 0 ? Dx.quiet : Dx.secondary)
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.md)
                    .frame(minHeight: 54)
                    .contentShape(.rect)
                    .opacity(dim ? 0.55 : 1)
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(key.label)
                .accessibilityValue("\(LibraryFilterKey.stateSpoken(state)), \(count)")
                .accessibilityAddTraits(state == 1 ? [.isButton, .isSelected] : .isButton)
            }

            Divider()
                .overlay(Dx.hairline)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.xs)

            Toggle(isOn: Binding(
                get: { choice.showTitles },
                set: { next in
                    VeraHaptics.tick()
                    var updated = choice
                    updated.showTitles = next
                    onChoose(updated)
                }
            )) {
                Text("Show titles")
                    .veraFont(.body)
                    .foregroundStyle(Dx.text)
            }
            .tint(Dx.accent)
            .padding(.horizontal, VeraSpace.gutter)
            .frame(minHeight: 52)

            HStack(alignment: .center, spacing: VeraSpace.md) {
                Text("Tap: only · again: hide · again: off")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if choice.filtering {
                    Button("Reset") {
                        VeraHaptics.tick()
                        onChoose(choice.cleared())
                    }
                    .veraFont(.label)
                    .foregroundStyle(Dx.ivory)
                    .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: .trailing)
                    .buttonStyle(VeraPressStyle())
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.xs)
        }
    }

    private var sortTab: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(LibrarySort.allCases) { sort in
                let selected = choice.sort == sort
                Button {
                    VeraHaptics.tick()
                    var updated = choice
                    if selected {
                        updated.down.toggle()
                    } else {
                        updated.sort = sort
                        updated.down = sort.defaultDown
                    }
                    onChoose(updated)
                } label: {
                    HStack(spacing: VeraSpace.lg) {
                        ZStack {
                            if selected {
                                Image(systemName: "arrow.down")
                                    .font(.system(size: 16, weight: .semibold))
                                    .foregroundStyle(Dx.accent)
                                    .rotationEffect(.degrees(choice.down ? 0 : 180))
                                    .animation(reduceMotion ? nil : VeraMotion.standard(VeraMotion.move), value: choice.down)
                            }
                        }
                        .frame(width: 22, height: 22)
                        .accessibilityHidden(true)

                        Text(sort.label)
                            .veraFont(selected ? .control : .body)
                            .foregroundStyle(Dx.text)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        if selected {
                            Text(sort.words(down: choice.down))
                                .veraFont(.meta)
                                .foregroundStyle(Dx.muted)
                        }
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.md)
                    .frame(minHeight: 54)
                    .background(selected ? Dx.raised : Color.clear)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(sort.label)
                .accessibilityValue(selected ? sort.spoken(down: choice.down) : "")
                .accessibilityHint(selected ? "Turn around" : "Sort by \(sort.label.lowercased())")
                .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            }

            Text("Tap the chosen one again to turn it around")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.md)
        }
    }

    private var groupTab: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(LibraryGroup.allCases) { group in
                let selected = choice.group == group
                Button {
                    VeraHaptics.tick()
                    if group == .categories && !hasCategories {
                        onEditCategories()
                    } else if !selected {
                        var updated = choice
                        updated.group = group
                        onChoose(updated)
                    }
                } label: {
                    HStack(spacing: VeraSpace.lg) {
                        Image(systemName: group.symbol)
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(selected ? Dx.accent : Dx.muted)
                            .frame(width: 22, height: 22)
                            .accessibilityHidden(true)

                        Text(group.label)
                            .veraFont(selected ? .control : .body)
                            .foregroundStyle(Dx.text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.md)
                    .frame(minHeight: 54)
                    .background(selected ? Dx.raised : Color.clear)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }

            Divider()
                .overlay(Dx.hairline)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.xs)

            Button {
                VeraHaptics.tick()
                onEditCategories()
            } label: {
                HStack(spacing: VeraSpace.md) {
                    Text("Edit categories")
                        .veraFont(.body)
                        .foregroundStyle(Dx.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .frame(minHeight: 54)
                .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.98))

            Text("Groups become the tabs. Films and Series move to Filter.")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.md)
        }
    }

    private func filterValueLabel(state: Int, count: Int) -> String {
        switch state {
        case 1: "Only · \(count)"
        case -1: "Hidden"
        default: "\(count)"
        }
    }
}

// MARK: - "Add N titles to" sheet

struct LibraryAddToSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    var ids: [String]
    var libraryIds: Set<String>
    var afterSave: (@MainActor (Set<String>) async -> Bool)? = nil
    var onDone: @MainActor (_ saved: Bool, _ undo: [LibraryCategory]?, _ message: String?) -> Void

    /** Whose categories are ticked: they're saved for nobody else */
    @State private var owner: TitleViewerStamp?
    @State private var before: Set<String> = []
    @State private var ticked: Set<String> = []
    @State private var initialized = false
    @State private var naming = false
    @State private var saving = false
    @State private var saveError: String?
    @State private var loadFailed = false
    @State private var footerHeight: CGFloat = 0

    private var titleText: String {
        "Add \(ids.count == 1 ? "1 title" : "\(ids.count) titles") to"
    }

    var body: some View {
        VeraSheet(title: titleText, detents: [.medium, .large], done: false) {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        if let saveError {
                            Text(saveError)
                                .veraFont(.meta)
                                .foregroundStyle(Dx.danger)
                                .padding(.horizontal, VeraSpace.gutter)
                                .padding(.bottom, VeraSpace.sm)
                        }

                        if loadFailed && !stremio.libraryLane.categoriesLoaded {
                            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                                Text("Couldn't load your categories. Check your connection and try again.")
                                    .veraFont(.meta)
                                    .foregroundStyle(Dx.danger)
                                VeraButton(label: "Try again") {
                                    Task { await ensureLoaded() }
                                }
                            }
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.vertical, VeraSpace.md)
                        } else {
                            ForEach(stremio.libraryLane.categories) { category in
                                let isOn = ticked.contains(category.id)
                                let count = LibraryCategory.count(category, in: libraryIds)
                                Button {
                                    VeraHaptics.tick()
                                    saveError = nil
                                    if isOn { ticked.remove(category.id) } else { ticked.insert(category.id) }
                                } label: {
                                    HStack(spacing: VeraSpace.lg) {
                                        LibraryTriBox(state: isOn ? 1 : 0)
                                        Text(category.name)
                                            .veraFont(.body)
                                            .foregroundStyle(Dx.text)
                                            .lineLimit(1)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                        Text("\(count)")
                                            .veraFont(.meta)
                                            .foregroundStyle(Dx.quiet)
                                    }
                                    .padding(.horizontal, VeraSpace.gutter)
                                    .padding(.vertical, VeraSpace.md)
                                    .frame(minHeight: 51)
                                    .contentShape(.rect)
                                }
                                .buttonStyle(VeraPressStyle(scale: 0.98))
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(category.name)
                                .accessibilityValue("\(isOn ? "Selected" : "Not selected"), \(count == 1 ? "1 title" : "\(count) titles")")
                                .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
                            }

                            Button {
                                VeraHaptics.tick()
                                saveError = nil
                                naming = true
                            } label: {
                                HStack(spacing: VeraSpace.lg) {
                                    Image(systemName: "plus")
                                        .font(.system(size: 16, weight: .semibold))
                                        .foregroundStyle(Dx.secondary)
                                        .frame(width: 22, height: 22)
                                        .accessibilityHidden(true)
                                    Text("New category")
                                        .veraFont(.body)
                                        .foregroundStyle(Dx.text)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                                .padding(.horizontal, VeraSpace.gutter)
                                .padding(.vertical, VeraSpace.md)
                                .frame(minHeight: 51)
                                .contentShape(.rect)
                            }
                            .buttonStyle(VeraPressStyle(scale: 0.98))
                            .disabled(!stremio.libraryLane.categoriesLoaded || saving)
                        }
                    }
                    .padding(.vertical, VeraSpace.sm)
                }
                .fitsSheet(under: footerHeight)

                VStack(spacing: 0) {
                    Divider().overlay(Dx.hairline)

                    VeraButton(label: "Done", kind: .primary, wide: true) {
                        commit()
                    }
                    .disabled(saving || !stremio.libraryLane.categoriesLoaded)
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.lg)
                }
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { footerHeight = $0 }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .onAppear {
            syncInitialTicksIfReady()
        }
        .task {
            await ensureLoaded()
        }
        .sheet(isPresented: $naming) {
            LibraryCategoryNameSheet(
                title: "New category",
                confirmLabel: "Add",
                initial: "",
                categories: stremio.libraryLane.categories
            ) { newName in
                naming = false
                let created = LibraryCategory(id: LibraryCategory.newId(), name: newName, ids: [])
                saving = true
                saveError = nil
                Task { @MainActor in
                    let ok = await stremio.saveLibraryCategories(stremio.libraryLane.categories + [created], as: owner)
                    saving = false
                    if ok {
                        ticked.insert(created.id)
                    } else {
                        ticked.remove(created.id)
                        saveError = "Couldn't save “\(newName)”. Check your connection and try again."
                    }
                }
            }
        }
    }

    private func syncInitialTicksIfReady() {
        guard !initialized, stremio.libraryLane.categoriesLoaded else { return }
        initialized = true
        owner = stremio.titleViewerStamp()
        let initial = LibraryCategory.checkedFor(stremio.libraryLane.categories, ids: ids)
        before = initial
        ticked = initial
    }

    private func ensureLoaded() async {
        if stremio.libraryLane.categoriesLoaded {
            loadFailed = false
            syncInitialTicksIfReady()
            return
        }
        guard let who = stremio.viewer?.id, let whoTag = stremio.veraTag(stremio.viewer) else {
            loadFailed = true
            return
        }
        let ok = await stremio.fetchLibraryCategories(for: who, tag: whoTag)
        loadFailed = !ok
        if ok { syncInitialTicksIfReady() }
    }

    private func commit() {
        guard !saving else { return }
        saving = true
        let pickedIds = ids
        let beforeSet = before
        let afterSet = ticked
        let hook = afterSave
        let whose = owner ?? stremio.titleViewerStamp()
        Task { @MainActor in
            guard stremio.sameTitleViewer(whose) else { return dismiss() }
            let now = stremio.libraryLane.categories
            let next = LibraryCategory.applyPick(now, ids: pickedIds, before: beforeSet, after: afterSet)
            let changed = next != now
            let savedCats: Bool
            if changed {
                savedCats = await stremio.saveLibraryCategories(next, as: whose)
            } else {
                savedCats = true
            }
            let savedHook: Bool
            if savedCats, let hook {
                savedHook = await hook(afterSet)
            } else {
                savedHook = savedCats
            }
            saving = false
            guard stremio.sameTitleViewer(whose) else { return dismiss() }
            if savedHook { VeraHaptics.confirm() }
            let names = next.filter { afterSet.contains($0.id) }.map(\.name)
            let message = changed ? LibraryCategory.addedWords(count: pickedIds.count, names: names) : nil
            onDone(savedHook, changed ? now : nil, message)
        }
    }
}

// MARK: - Edit categories sheet

struct LibraryEditCategoriesSheet: View {
    @Environment(Stremio.self) private var stremio
    /** Whose categories the rows are: they're saved for nobody else */
    @State private var owner: TitleViewerStamp?
    @State private var saves = 0
    @State private var rows: [LibraryCategory] = []
    @State private var naming = false
    @State private var renaming: LibraryCategory?
    @State private var deleting: LibraryCategory?
    @State private var saveFailed = false
    @State private var loadFailed = false

    private var libraryIds: Set<String>? {
        stremio.libraryLane.all.map { Set($0.map(\.id)) }
    }

    var body: some View {
        VeraSheet(title: "Edit categories", detents: [.large]) {
            VStack(alignment: .leading, spacing: 0) {
                Text("Drag to reorder. Tap the pencil to rename. Deleting a category keeps its titles in your Library.")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.sm)
                    .padding(.bottom, VeraSpace.xs)

                if saveFailed {
                    Text("Couldn't save your categories. Check your connection and try again.")
                        .veraFont(.meta)
                        .foregroundStyle(Dx.danger)
                        .padding(.horizontal, VeraSpace.gutter)
                        .padding(.bottom, VeraSpace.xs)
                } else if loadFailed && !stremio.libraryLane.categoriesLoaded {
                    HStack(spacing: VeraSpace.sm) {
                        Text("Couldn't load your categories. Check your connection and try again.")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.danger)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button("Try again") {
                            Task { await ensureLoaded() }
                        }
                        .veraFont(.label)
                        .foregroundStyle(Dx.ivory)
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.bottom, VeraSpace.xs)
                }

                VeraList {
                    Section {
                        ForEach(Array(rows.enumerated()), id: \.element.id) { index, category in
                            let count = libraryIds.map { LibraryCategory.count(category, in: $0) } ?? category.ids.count
                            HStack(spacing: VeraSpace.sm) {
                                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                                    Text(category.name)
                                        .veraFont(.card)
                                        .foregroundStyle(Dx.text)
                                        .lineLimit(1)
                                    Text(count == 1 ? "1 title" : "\(count) titles")
                                        .veraFont(.meta)
                                        .foregroundStyle(Dx.quiet)
                                        .lineLimit(1)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)

                                Button {
                                    VeraHaptics.tick()
                                    renaming = category
                                } label: {
                                    Image(systemName: "pencil")
                                        .font(.system(size: 17, weight: .medium))
                                        .foregroundStyle(Dx.text)
                                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                                        .contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Rename \(category.name)")

                                Button {
                                    VeraHaptics.tick()
                                    deleting = category
                                } label: {
                                    Image(systemName: "trash")
                                        .font(.system(size: 17, weight: .medium))
                                        .foregroundStyle(Dx.text)
                                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                                        .contentShape(.rect)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Delete \(category.name)")
                            }
                            .deleteDisabled(true)
                            .accessibilityAction(named: "Move up") { moveRow(from: index, to: index - 1) }
                            .accessibilityAction(named: "Move down") { moveRow(from: index, to: index + 1) }
                        }
                        .onMove { source, destination in
                            var next = rows
                            next.move(fromOffsets: source, toOffset: destination)
                            rows = next
                            VeraHaptics.tick()
                            persist(next)
                        }

                        Button {
                            VeraHaptics.tick()
                            naming = true
                        } label: {
                            HStack(spacing: VeraSpace.md) {
                                Image(systemName: "plus")
                                    .font(.system(size: 17, weight: .semibold))
                                    .foregroundStyle(Dx.text)
                                    .frame(width: 28, height: VeraSize.touch)
                                    .accessibilityHidden(true)
                                Text("New category")
                                    .veraFont(.card)
                                    .foregroundStyle(Dx.text)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .disabled(!stremio.libraryLane.categoriesLoaded)
                        .deleteDisabled(true)
                        .moveDisabled(true)
                    }
                }
                .environment(\.editMode, .constant(.active))
            }
        }
        .onAppear {
            rows = stremio.libraryLane.categories
        }
        .task {
            await ensureLoaded()
        }
        .onChange(of: stremio.libraryLane.categories) { _, latest in
            rows = latest
        }
        .sheet(isPresented: $naming) {
            LibraryCategoryNameSheet(
                title: "New category",
                confirmLabel: "Add",
                initial: "",
                categories: rows
            ) { name in
                naming = false
                let next = rows + [LibraryCategory(id: LibraryCategory.newId(), name: name, ids: [])]
                rows = next
                persist(next)
            }
        }
        .sheet(item: $renaming) { category in
            LibraryCategoryNameSheet(
                title: "Rename category",
                confirmLabel: "Rename",
                initial: category.name,
                categories: rows,
                renamingId: category.id
            ) { name in
                renaming = nil
                let next = rows.map { $0.id == category.id ? LibraryCategory(id: $0.id, name: name, ids: $0.ids) : $0 }
                rows = next
                persist(next)
            }
        }
        .alert(
            deleting.map { "Delete “\($0.name)”?" } ?? "",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })
        ) {
            Button("Delete", role: .destructive) {
                guard let target = deleting else { return }
                deleting = nil
                let next = rows.filter { $0.id != target.id }
                rows = next
                persist(next)
            }
            Button("Cancel", role: .cancel) { deleting = nil }
        } message: {
            if let target = deleting {
                let n = libraryIds.map { LibraryCategory.count(target, in: $0) } ?? target.ids.count
                Text(deleteMessage(count: n))
            }
        }
    }

    private func deleteMessage(count n: Int) -> String {
        switch n {
        case 0: "It has no titles."
        case 1: "Its title stays in your Library."
        default: "Its \(n) titles stay in your Library."
        }
    }

    private func moveRow(from: Int, to: Int) {
        guard rows.indices.contains(from), rows.indices.contains(to), from != to else { return }
        var next = rows
        let item = next.remove(at: from)
        next.insert(item, at: to)
        rows = next
        VeraHaptics.tick()
        persist(next)
    }

    private func ensureLoaded() async {
        guard let who = stremio.viewer?.id, let whoTag = stremio.veraTag(stremio.viewer) else {
            loadFailed = !stremio.libraryLane.categoriesLoaded
            return
        }
        owner = stremio.titleViewerStamp()
        let ok = await stremio.fetchLibraryCategories(for: who, tag: whoTag)
        loadFailed = !ok && !stremio.libraryLane.categoriesLoaded
        rows = stremio.libraryLane.categories
    }

    private func persist(_ next: [LibraryCategory]) {
        saves += 1
        let mine = saves
        Task { @MainActor in
            let ok = await stremio.saveLibraryCategories(next, as: owner)
            // (an older one can answer last: the newest says whether it was kept)
            guard mine == saves else { return }
            saveFailed = !ok
            if !ok {
                rows = stremio.libraryLane.categories
            }
        }
    }
}

// MARK: - New / Rename category sheet (uses VeraShared.categoryProblem when isHere is true)

struct LibraryCategoryNameSheet: View {
    @Environment(\.dismiss) private var dismiss
    var title: String
    var confirmLabel: String
    var initial: String
    var categories: [LibraryCategory]
    var renamingId: String? = nil
    var onConfirm: (String) -> Void

    @State private var name = ""
    @State private var problem: String?
    @State private var checking = false
    @FocusState private var focused: Bool

    var body: some View {
        VeraSheet(title: title, detents: [.medium], done: false) {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                TextField("", text: $name, prompt: Text.veraPrompt("Comfort, Date night…"))
                    .veraFont(.body)
                    .textInputAutocapitalization(.sentences)
                    .submitLabel(.done)
                    .focused($focused)
                    .veraField()
                    .accessibilityLabel("Category name")
                    .onChange(of: name) { _, next in
                        if next.count > LibraryCategory.nameMax {
                            name = String(next.prefix(LibraryCategory.nameMax))
                        }
                        if problem != nil { problem = nil }
                    }
                    .onSubmit { submit() }

                if let problem {
                    Text(problem)
                        .veraFont(.meta)
                        .foregroundStyle(Dx.danger)
                }

                VeraButton(label: confirmLabel, kind: .primary, wide: true) {
                    submit()
                }
                .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || checking)

                Spacer(minLength: 0)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.lg)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
        .onAppear {
            name = initial
            focused = true
        }
    }

    private func submit() {
        guard !checking else { return }
        let candidate = name
        checking = true
        Task { @MainActor in
            let issue = await LibraryCategory.nameProblem(candidate, in: categories, renaming: renamingId)
            checking = false
            if let issue {
                problem = issue
            } else {
                onConfirm(candidate.trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }
    }
}

// MARK: - Single-title category picker (Home: UI/Home/HomeCards.swift)

/**
 * "Add 1 title to" from a hold menu, where no title page is open (that has its own: CategoryPickerSheet).
 * Adds the title to My List if it isn't in Library yet and at least one category is ticked, with Undo.
 */
struct LibraryCategoryPickSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    var title: Title

    /** Whose sheet this is: it saves, says and undoes nothing for anyone else */
    @State private var owner: TitleViewerStamp?
    @State private var ready = false
    @State private var inList = false
    @State private var libraryIds: Set<String> = []
    @State private var joinedList = false
    @State private var listFailed = false

    var body: some View {
        Group {
            if ready {
                LibraryAddToSheet(
                    ids: [title.id],
                    libraryIds: libraryIds,
                    afterSave: { ticked in
                        guard let owner, stremio.sameTitleViewer(owner) else { return false }
                        guard !ticked.isEmpty, !inList else { return true }
                        let who = owner.viewerId
                        let whoArg: Any = who.map { $0 as Any } ?? NSNull()
                        let item = LibraryItem(title)
                        let raw = await stremio.dxForViewer(who, "phone.veraSearchList", item.bridgePayload, true, whoArg)
                        let ok = (raw as? JSON)?.bool("ok") == true
                        // (Home, Search and the title's page show it too: TitleChanged.swift)
                        if ok { stremio.noteTitleInList(title, inList: true, for: who, stamp: owner) }
                        joinedList = ok
                        listFailed = !ok
                        return ok
                    },
                    onDone: { saved, undo, _ in
                        finish(saved: saved, undo: undo)
                    }
                )
            } else {
                VeraSheet(title: "Add 1 title to", detents: [.medium], done: false) {
                    Loading(text: "Loading categories…")
                }
            }
        }
        .task { await prepare() }
    }

    private func prepare() async {
        guard let who = stremio.viewer?.id, let whoTag = stremio.veraTag(stremio.viewer) else {
            dismiss()
            return
        }
        owner = stremio.titleViewerStamp()
        guard await stremio.fetchLibraryCategories(for: who, tag: whoTag) else {
            if stremio.viewer?.id == who { stremio.show("Couldn't load your categories. Try again.") }
            dismiss()
            return
        }
        let marksRaw = await stremio.dxForViewer(who, "phone.veraSearchMarks", [title.id]) as? JSON
        guard stremio.viewer?.id == who, stremio.veraTag(stremio.viewer) == whoTag else { dismiss(); return }
        if marksRaw?.bool("loading") == true {
            stremio.show("Your library is still loading. Try again in a moment.")
            dismiss()
            return
        }
        inList = marksRaw?.object("marks")?.object(title.id)?.bool("inList") ?? title.inLibrary
        libraryIds = Set((stremio.libraryLane.all ?? []).map(\.id))
        ready = true
    }

    private func finish(saved: Bool, undo: [LibraryCategory]?) {
        let didJoin = joinedList
        let didFailList = listFailed
        dismiss()
        guard let owner, stremio.sameTitleViewer(owner) else { return }
        let who = owner.viewerId
        if !saved {
            if !didFailList {
                stremio.show("Couldn't save categories. Try again.")
                return
            }
            if let undo {
                Task { _ = await stremio.saveLibraryCategories(undo, as: owner) }
            }
            stremio.show("Couldn't add \(title.name) to My List. Try again.")
            return
        }
        guard undo != nil || didJoin else { return }
        let names = stremio.libraryLane.categories.filter { $0.ids.contains(title.id) }.map(\.name)
        stremio.show(LibraryCategory.pickWords(name: title.name, names: names, joinedList: didJoin)) {
            guard stremio.sameTitleViewer(owner) else { return }
            Task { @MainActor in
                var ok = true
                if didJoin {
                    let item = LibraryItem(title)
                    let whoArg: Any = who.map { $0 as Any } ?? NSNull()
                    let raw = await stremio.dxForViewer(who, "phone.veraSearchList", item.bridgePayload, false, whoArg)
                    ok = (raw as? JSON)?.bool("ok") == true
                    if ok { stremio.noteTitleInList(title, inList: false, for: who, stamp: owner) }
                }
                guard stremio.sameTitleViewer(owner) else { return }
                if ok, let undo {
                    ok = await stremio.saveLibraryCategories(undo, as: owner)
                    guard stremio.sameTitleViewer(owner) else { return }
                }
                if !ok { stremio.show("Couldn't undo. Try again in a moment.") }
            }
        }
    }
}
