import SwiftUI

/** Scores and reviews (ReviewsSection on Android): MDBList, Wikidata, Wikipedia and TMDB, with the keys set in Vera settings */
struct ReviewsView: View {
    var title: Title
    /** nil: still on their way */
    var reviews: Reviews?

    var body: some View {
        VeraSheet(title: "Reviews", meta: title.name) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.xl) {
                    if let r = reviews {
                        if !r.scores.isEmpty { scores(r.scores) }
                        if !r.critics.isEmpty {
                            group("What critics said") { ReviewCard(text: r.critics.joined(separator: "\n\n"), lines: 5) }
                        }
                        if !r.audience.isEmpty {
                            group(r.audienceTotal > r.audience.count ? "Audience reviews · \(r.audience.count) of \(r.audienceTotal)" : "Audience reviews") {
                                ForEach(TitleWords.lines(r.audience)) { line in
                                    let review = line.value
                                    ReviewCard(
                                        heading: review.author, date: review.date,
                                        score: review.rating.map { "\(Int($0.rounded()))/10" },
                                        text: review.text, lines: 6
                                    )
                                }
                            }
                        }
                        if r.scores.isEmpty && r.critics.isEmpty && r.audience.isEmpty && r.audienceProblem == nil && r.problem == nil {
                            EmptyState(symbol: "star", title: "No reviews yet", text: "Nobody has reviewed this one where Vera looks.")
                        }
                        notes(r)
                    } else {
                        Loading()
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.lg)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .fitsSheet()
        }
    }

    private func group<Content: View>(_ heading: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Text(heading).veraFont(.label).foregroundStyle(Dx.muted).accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func scores(_ scores: [Score]) -> some View {
        let lines = TitleWords.lines(scores)
        return group("Scores") {
            VStack(spacing: 0) {
                ForEach(lines) { line in
                    let score = line.value
                    HStack(spacing: VeraSpace.md) {
                        VStack(alignment: .leading, spacing: VeraSpace.hair) {
                            Text(score.name).veraFont(.card).foregroundStyle(Dx.text)
                            if !score.note.isEmpty { Text(score.note).veraFont(.meta).foregroundStyle(Dx.muted) }
                        }
                        Spacer(minLength: 0)
                        Text(score.value).veraFont(.header).foregroundStyle(Dx.text)
                    }
                    .padding(.vertical, VeraSpace.sm)
                    .accessibilityElement(children: .combine)
                    if line.id != lines.last?.id { Rectangle().fill(Dx.hairline).frame(height: 1) }
                }
            }
        }
    }

    @ViewBuilder
    private func notes(_ r: Reviews) -> some View {
        let lines = [
            r.audienceProblem.map { "\($0). Check the TMDB key in Vera settings." },
            r.problem,
            r.critics.isEmpty ? nil : "Summary from Wikipedia (CC BY-SA)",
            r.audience.isEmpty ? nil : "This product uses the TMDB API but is not endorsed or certified by TMDB",
        ].compactMap { $0 }
        if !lines.isEmpty {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                ForEach(Array(lines.enumerated()), id: \.offset) { Text($0.element).veraFont(.meta).foregroundStyle(Dx.quiet) }
            }
        }
    }
}

/** One review: its first lines, and all of it once it's tapped */
private struct ReviewCard: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var heading: String?
    var date = ""
    var score: String?
    var text: String
    var lines: Int

    @State private var open = false

    var body: some View {
        Button {
            withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { open.toggle() }
        } label: {
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                if let heading {
                    HStack(alignment: .firstTextBaseline, spacing: VeraSpace.sm) {
                        Text(heading).veraFont(.card).foregroundStyle(Dx.text).lineLimit(1)
                        Spacer(minLength: 0)
                        if let score { Text(score).veraFont(.label).foregroundStyle(Dx.amber) }
                    }
                }
                Text(text)
                    .veraFont(.small)
                    .foregroundStyle(Dx.secondary)
                    .lineLimit(open ? nil : lines)
                    .multilineTextAlignment(.leading)
                if !date.isEmpty { Text(date).veraFont(.meta).foregroundStyle(Dx.muted) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(VeraSpace.lg)
            .background(Dx.raised, in: RoundedRectangle(cornerRadius: VeraRadius.control))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint(open ? "Shows less" : "Shows all of it")
    }
}
