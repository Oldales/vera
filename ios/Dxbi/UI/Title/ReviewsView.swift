import SwiftUI

/** Scores and reviews: MDBList, Wikidata, TMDB (with keys set in Vera settings) */
struct ReviewsView: View {
    var title: Title
    var reviews: Reviews?

    var body: some View {
        VeraSheet(title: title.name, meta: "Ratings and reviews") {
            VeraList {
                if let r = reviews {
                    if !r.scores.isEmpty {
                        VeraSection("Scores") {
                            ForEach(r.scores) { s in
                                HStack {
                                    VStack(alignment: .leading) {
                                        Text(s.name).veraFont(.card)
                                        if !s.note.isEmpty { Text(s.note).veraFont(.meta).foregroundStyle(Dx.muted) }
                                    }
                                    Spacer()
                                    Text(s.value).veraFont(.sheet)
                                }
                            }
                        }
                    }
                    if !r.critics.isEmpty {
                        VeraSection("Critics") { ForEach(r.critics, id: \.self) { Text($0) } }
                    }
                    VeraSection(r.audienceTotal > 0 ? "Audience · \(r.audienceTotal)" : "Audience") {
                        if r.audience.isEmpty {
                            Text(r.audienceProblem ?? "No audience reviews for this one.").foregroundStyle(Dx.muted)
                        }
                        ForEach(r.audience) { review in
                            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                                HStack {
                                    Text(review.author).veraFont(.card)
                                    if let rating = review.rating { Label(String(format: "%.0f", rating), systemImage: "star.fill").veraFont(.label).foregroundStyle(Dx.amber) }
                                    Spacer()
                                    Text(review.date).veraFont(.meta).foregroundStyle(Dx.muted)
                                }
                                Text(review.text).veraFont(.small).foregroundStyle(Dx.secondary).lineLimit(12)
                            }
                            .padding(.vertical, VeraSpace.xs)
                        }
                    }
                    if let p = r.problem { Section { Text(p).veraFont(.meta).foregroundStyle(Dx.muted) } }
                } else {
                    Loading()
                }
            }
        }
    }
}
