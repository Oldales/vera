import SwiftUI

// The sheets a title's page opens: More, Cast & Info, Add to category, and the parental PIN. TitleView says which one is open
// and does what's picked in it; none of them closes itself, except by its own Cancel or Done.

/** Tells the sheet around this ScrollView how tall its content is, so on an iPad the sheet is no taller (VeraList says it itself) */
private struct FitsSheet: ViewModifier {
    @Environment(\.veraSheetMeasure) private var measure
    /** What stands under the ScrollView in the same sheet */
    var under: CGFloat
    @State private var inside: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
                inside = height
                if height > 0 { measure?(height + under) }
            }
            .onChange(of: under) { if inside > 0 { measure?(inside + under) } }
    }
}

extension View {
    func fitsSheet(under: CGFloat = 0) -> some View { modifier(FitsSheet(under: under)) }
}

/** What else can be done with a title (MoreSheet in VeraDetailSheets.kt) */
struct TitleMoreSheet: View {
    var title: Title
    /** Whether the page has its answer yet: before that what's watched isn't known */
    var ready: Bool
    var hidden: Bool
    /** Allowed for kids profiles */
    var allowed: Bool
    var rows: [MoreRow]
    var share: URL?
    var thumbs: ThumbVisit?
    var onPick: (MoreRow) -> Void

    private var shareText: String { title.year.map { "\(title.name) (\($0))" } ?? title.name }

    var body: some View {
        VeraSheet(title: title.name, meta: MoreSheetRules.meta(type: title.type, year: title.year, runtime: title.runtime), done: false) {
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                        if MoreSheetRules.dividerBefore(rows, at: index) {
                            Rectangle().fill(Dx.hairline).frame(height: 1)
                        }
                        line(row)
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.sm)
            }
            .fitsSheet()
        }
    }

    @ViewBuilder
    private func line(_ row: MoreRow) -> some View {
        switch row {
        case .watched:
            MoreActionRow(
                icon: title.watched ? "checkmark.circle.fill" : "checkmark.circle",
                label: MoreSheetRules.watchedLabel(title.watched),
                tone: title.watched ? .accent : .normal,
                enabled: ready
            ) { onPick(row) }
        case .rating: if let thumbs { TitleThumbsLine(visit: thumbs, inline: true) }
        case .category: MoreActionRow(icon: "tag", label: "Add to category") { onPick(row) }
        case .reviews: MoreActionRow(icon: "star", label: "Reviews") { onPick(row) }
        case .trailer: MoreActionRow(icon: "film", label: "Trailer") { onPick(row) }
        case .otherApp: MoreActionRow(icon: "arrow.up.forward.app", label: "Play with external player") { onPick(row) }
        case .allowKids:
            MoreActionRow(
                icon: "figure.and.child.holdinghands",
                label: allowed ? "Allowed for kids" : "Allow for kids",
                tone: allowed ? .accent : .normal
            ) { onPick(row) }
        case .infoCredits: MoreActionRow(icon: "info.circle", label: "Info & Credits") { onPick(row) }
        case .share:
            Group {
                if let share {
                    ShareLink(item: share, message: Text(title.name)) { shareFace }
                } else {
                    ShareLink(item: shareText) { shareFace }
                }
            }
            .buttonStyle(VeraPressStyle(scale: 0.98))
        case .hide:
            MoreActionRow(
                icon: hidden ? "eye" : "nosign",
                label: hidden ? "Hidden (tap to unhide)" : "Hide from lists",
                tone: hidden ? .normal : .destructive
            ) { onPick(row) }
        }
    }

    private var shareFace: some View { MoreActionRowFace(icon: "square.and.arrow.up", label: "Share", tone: .normal, enabled: true) }
}

/** Everyone in it, and its facts (InfoSheet in VeraFilmPage.kt) */
struct TitleInfoSheet: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var title: Title
    var details: Details?
    var about: TitleAbout?
    var cast: [TitlePerson]
    var onPerson: (TitlePerson) -> Void

    private var facts: [(String, String)] {
        var rows: [(String, String)] = []
        if title.type == "series" {
            if let creators = about?.creators, !creators.isEmpty {
                rows.append(("Created by", creators.joined(separator: ", ")))
            }
            if let status = about?.status, !status.isEmpty {
                rows.append(("Status", status))
            }
        } else {
            let dirs = (about?.directorPeople.map(\.name)).flatMap { $0.isEmpty ? nil : $0 } ?? details?.directors ?? []
            if !dirs.isEmpty {
                rows.append((dirs.count > 1 ? "Directors" : "Director", dirs.joined(separator: ", ")))
            }
            if let writers = about?.writers, !writers.isEmpty {
                rows.append((writers.count > 1 ? "Writers" : "Writer", writers.joined(separator: ", ")))
            }
        }
        if let released = about?.released, let formatted = TitleWords.airDate(released) {
            rows.append((title.type == "series" ? "First aired" : "Released", formatted))
        }
        if title.type == "movie", let online = about?.release?.text("onlineDate"), TitleWords.recent(online), let day = TitleWords.airDate(online) {
            rows.append(("Digital release", day))
        }
        if let country = about?.country, !country.isEmpty {
            rows.append(("Country", country))
        }
        if let awards = about?.awards, !awards.isEmpty {
            rows.append(("Awards", awards))
        }
        return rows
    }

    var body: some View {
        VeraSheet(title: "Cast & Info", meta: title.name, detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.xl) {
                    if !cast.isEmpty {
                        VStack(alignment: .leading, spacing: VeraSpace.md) {
                            Text("Cast & Crew")
                                .veraFont(.header)
                                .foregroundStyle(Dx.text)
                                .accessibilityAddTraits(.isHeader)
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: textSize.isAccessibilitySize ? TitlePersonCircle.width(textSize) : 76), spacing: VeraSpace.md)], spacing: VeraSpace.lg) {
                                ForEach(TitleWords.lines(cast)) { line in
                                    Button {
                                        VeraHaptics.tick()
                                        onPerson(line.value)
                                    } label: {
                                        TitlePersonCircle(person: line.value)
                                    }
                                    .buttonStyle(VeraPressStyle())
                                }
                            }
                        }
                    }

                    if !facts.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            Text("Details")
                                .veraFont(.header)
                                .foregroundStyle(Dx.text)
                                .accessibilityAddTraits(.isHeader)
                                .padding(.bottom, VeraSpace.md)
                            ForEach(Array(facts.enumerated()), id: \.offset) { _, pair in
                                Rectangle().fill(Dx.hairline).frame(height: 1)
                                HStack(alignment: .top, spacing: VeraSpace.md) {
                                    Text(pair.0)
                                        .veraFont(.meta)
                                        .foregroundStyle(Dx.muted)
                                        .frame(minWidth: 88, alignment: .leading)
                                    Text(pair.1)
                                        .veraFont(.meta)
                                        .foregroundStyle(Dx.text)
                                        .multilineTextAlignment(.trailing)
                                        .frame(maxWidth: .infinity, alignment: .trailing)
                                }
                                .padding(.vertical, VeraSpace.sm)
                            }
                            Rectangle().fill(Dx.hairline).frame(height: 1)
                        }
                    }

                    if cast.isEmpty && facts.isEmpty {
                        Text("No additional details available for this title yet.")
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.lg)
            }
            .fitsSheet()
        }
    }
}

/** Someone in it: a photo, or their initials, with who they play. In the page's cast row and in Cast & Info */
struct TitlePersonCircle: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var person: TitlePerson

    /** How wide it is: at the largest text sizes a name needs more than its photo does */
    static func width(_ textSize: DynamicTypeSize) -> CGFloat { textSize.isAccessibilitySize ? 140 : 82 }

    var body: some View {
        VStack(spacing: VeraSpace.xs) {
            ZStack {
                Text(TitleWords.initials(person.name))
                    .veraFont(.card)
                    .foregroundStyle(Dx.muted)
                if let photo = person.photo, let url = URL(string: photo) {
                    Art(url: url, maxPixelSize: 384)
                }
            }
            .frame(width: 68, height: 68)
            .background(Dx.raised, in: .circle)
            .clipShape(.circle)
            .overlay(Circle().strokeBorder(Dx.hairline))

            Text(person.name)
                .veraFont(.meta)
                .foregroundStyle(Dx.text)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .padding(.top, VeraSpace.xs)

            if let role = person.character, !role.isEmpty {
                Text(role)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                    .multilineTextAlignment(.center)
            }
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .frame(width: Self.width(textSize))
    }
}

/** Which of the viewer's Library categories it's in (VeraLibraryCategoryRules.kt). A title put in one is in My List too */
struct CategoryPickerSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    var title: Title
    var inList: Bool

    /** Whose categories these are: they're only ever saved for that viewer */
    @State private var who = ""
    @State private var owner: TitleViewerStamp?
    @State private var categories: [LibraryCategory] = []
    @State private var before: [LibraryCategory] = []
    @State private var ticked: Set<String> = []
    @State private var loading = true
    @State private var loadError: String?
    @State private var saving = false
    @State private var addingNew = false
    @State private var newName = ""
    @State private var nameProblem: String?
    @State private var footer: CGFloat = 0

    var body: some View {
        VeraSheet(title: "Add to category", meta: title.name, detents: [.medium, .large], done: false) {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: VeraSpace.sm) {
                        if loading {
                            Loading(text: "Loading categories…")
                        } else if let loadError {
                            EmptyState(symbol: "tag.slash", title: "Couldn't load categories", text: loadError)
                        } else {
                            if categories.isEmpty && !addingNew {
                                Text("Create your first category to organise your Library.")
                                    .veraFont(.small)
                                    .foregroundStyle(Dx.muted)
                                    .padding(.vertical, VeraSpace.sm)
                            }
                            ForEach(categories) { category in
                                categoryRow(category)
                            }
                            if addingNew {
                                newCategoryBox
                            } else {
                                Button {
                                    VeraHaptics.tick()
                                    addingNew = true
                                } label: {
                                    HStack(spacing: VeraSpace.md) {
                                        Image(systemName: "plus.circle")
                                            .font(.system(size: 20, weight: .semibold))
                                            .foregroundStyle(Dx.ivory)
                                        Text("New category")
                                            .veraFont(.control)
                                            .foregroundStyle(Dx.ivory)
                                        Spacer()
                                    }
                                    .frame(minHeight: 50)
                                    .contentShape(.rect)
                                }
                                .buttonStyle(VeraPressStyle(scale: 0.98))
                            }
                        }
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.md)
                }
                .fitsSheet(under: footer)

                if !loading && loadError == nil {
                    Rectangle().fill(Dx.hairline).frame(height: 1)
                    HStack(spacing: VeraSpace.md) {
                        VeraButton(label: "Cancel", wide: true) { dismiss() }
                        VeraButton(label: saving ? "Saving…" : "Done", kind: .primary, wide: true) { save() }
                            .disabled(saving)
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.md)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { footer = $0 + 1 }
                }
            }
        }
        .task {
            who = stremio.viewer?.id ?? ""
            owner = stremio.titleViewerStamp()
            if let loaded = await stremio.libraryCategories(of: who) {
                categories = loaded
                before = loaded
                ticked = Set(loaded.filter { $0.ids.contains(title.id) }.map(\.id))
            } else {
                loadError = "Try again in a moment."
            }
            loading = false
        }
    }

    private func categoryRow(_ category: LibraryCategory) -> some View {
        let on = ticked.contains(category.id)
        return Button {
            VeraHaptics.tick()
            if on { ticked.remove(category.id) } else { ticked.insert(category.id) }
        } label: {
            HStack(spacing: VeraSpace.md) {
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 22))
                    .foregroundStyle(on ? Dx.ivory : Dx.muted)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(category.name).veraFont(.card).foregroundStyle(Dx.text).lineLimit(1)
                    Text("\(category.ids.count) title\(category.ids.count == 1 ? "" : "s")")
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                }
                Spacer()
            }
            .frame(minHeight: 52)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var newCategoryBox: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            TextField("Category name", text: $newName)
                .veraFont(.body)
                .foregroundStyle(Dx.text)
                .textInputAutocapitalization(.words)
                .submitLabel(.done)
                .onSubmit { addNewCategory() }
                .veraField()
            if let nameProblem {
                Text(nameProblem)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.danger)
            }
            HStack(spacing: VeraSpace.sm) {
                VeraButton(label: "Cancel") {
                    addingNew = false
                    newName = ""
                    nameProblem = nil
                }
                VeraButton(label: "Add", kind: .primary) { addNewCategory() }
            }
        }
        .padding(.vertical, VeraSpace.sm)
    }

    private func addNewCategory() {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            let sharedProblem: String?
            if VeraShared.shared.isHere {
                sharedProblem = await VeraShared.shared.categoryProblem(trimmed, others: categories.map(\.name))
            } else {
                sharedProblem = nil
            }
            if let problem = sharedProblem ?? TitleWords.categoryNameProblem(trimmed, existing: categories) {
                nameProblem = problem
                return
            }
            let created = LibraryCategory(id: TitleWords.newCategoryId(), name: trimmed, ids: [])
            categories.append(created)
            ticked.insert(created.id)
            newName = ""
            nameProblem = nil
            addingNew = false
        }
    }

    /** Stremio's My List goes by the title that's open: only while it's this one */
    private var opened: Bool {
        stremio.details?.state == .ready && stremio.details?.metaId == title.id && stremio.titleLane.pages.asked == title.id
    }

    /** Another title can be open by now: then by its id, as from a hold menu */
    private func setInList(_ on: Bool, for who: String) async -> TitleSaved {
        guard let owner, stremio.sameTitleViewer(owner) else { return .gone }
        if opened { return await stremio.setInLibrary(on) }
        let answer = await stremio.dxForViewer(who, "phone.veraSearchList", LibraryItem(title).bridgePayload, on, who) as? JSON
        guard stremio.sameTitleViewer(owner) else { return .gone }
        guard answer?.bool("ok") == true else { return .failed }
        stremio.noteTitleInList(title, inList: on, for: who, stamp: owner)
        return .done
    }

    private func save() {
        guard let owner, stremio.sameTitleViewer(owner) else { return dismiss() }
        saving = true
        let who = self.who, before = self.before, title = self.title
        let updated = categories.map { c in
            LibraryCategory(id: c.id, name: c.name, ids: c.ids.filter { $0 != title.id } + (ticked.contains(c.id) ? [title.id] : []))
        }
        let names = updated.filter { ticked.contains($0.id) }.map(\.name)
        let joins = !ticked.isEmpty && !inList
        Task {
            switch await stremio.saveLibraryCategories(updated, of: who) {
            case .done: break
            case .gone: return dismiss()
            case .failed:
                saving = false
                return stremio.show("Couldn't save categories. Try again.")
            }
            if joins {
                switch await setInList(true, for: who) {
                case .done: break
                case .gone: return dismiss()
                case .failed:
                    // (in a category but not in My List it would be nowhere to be seen)
                    _ = await stremio.saveLibraryCategories(before, of: who)
                    guard stremio.sameTitleViewer(owner) else { return dismiss() }
                    saving = false
                    return stremio.show("Couldn't add \(title.name) to My List. Try again.")
                }
            }
            guard stremio.sameTitleViewer(owner) else { return dismiss() }
            VeraHaptics.confirm()
            dismiss()
            stremio.show(TitleWords.categoryPickWords(titleName: title.name, names: names, joinedList: joins)) {
                Task {
                    guard stremio.sameTitleViewer(owner) else { return }
                    switch await stremio.saveLibraryCategories(before, of: who) {
                    case .gone: return
                    case .failed: return stremio.show("Couldn't undo that. Try again.")
                    case .done: break
                    }
                    if joins, await setInList(false, for: who) == .failed { stremio.show("Couldn't take it out of My List. Try again.") }
                }
            }
        }
    }
}

/** The parental PIN, to let one title through on a kids profile */
struct TitleAllowPinSheet: View {
    @Environment(\.dismiss) private var dismiss
    var viewerName: String
    var error: String?
    var onSubmit: (String) -> Void

    @State private var pin = ""
    @State private var tall: CGFloat?

    var body: some View {
        VeraSheet(title: "Let \(viewerName) watch this?", meta: "Enter your parental PIN", detents: [.medium], done: false, contentHeight: tall) {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                SecureField("Parental PIN", text: $pin)
                    .keyboardType(.numberPad)
                    .veraFont(.body)
                    .foregroundStyle(Dx.text)
                    .veraField()
                if let error, !error.isEmpty {
                    Text(error).veraFont(.meta).foregroundStyle(Dx.danger)
                }
                HStack(spacing: VeraSpace.md) {
                    VeraButton(label: "Cancel", wide: true) { dismiss() }
                    VeraButton(label: "Allow", kind: .primary, wide: true) { onSubmit(pin) }
                        .disabled(pin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.lg)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall = $0 }
            .frame(maxHeight: .infinity, alignment: .top)
        }
    }
}

private struct MoreActionRow: View {
    enum Tone { case normal, accent, destructive }
    var icon: String
    var label: String
    var tone = Tone.normal
    var enabled = true
    var action: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            MoreActionRowFace(icon: icon, label: label, tone: tone, enabled: enabled)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .disabled(!enabled)
    }
}

private struct MoreActionRowFace: View {
    var icon: String
    var label: String
    var tone: MoreActionRow.Tone
    var enabled: Bool

    private var iconColor: Color {
        if !enabled { return Dx.quiet }
        switch tone {
        case .normal: return Dx.muted
        case .accent: return Dx.accent
        case .destructive: return Dx.danger
        }
    }

    private var labelColor: Color {
        if !enabled { return Dx.quiet }
        switch tone {
        case .destructive: return Dx.danger
        default: return Dx.text
        }
    }

    var body: some View {
        HStack(spacing: VeraSpace.lg) {
            Image(systemName: icon)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(iconColor)
                .frame(width: 24)
            Text(label)
                .veraFont(.control)
                .foregroundStyle(labelColor)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(minHeight: 50)
        .contentShape(.rect)
    }
}
