import Foundation
import Observation

/** Home's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class HomeLane: LaneState {
    func forget() {}
}

/** Home (lane 1): its rows and billboard, in the viewer's order */
extension Stremio {
    func refreshLayout(gen: Int, whoTag: String?) async {
        if let l = await dx("phone.layout") as? JSON {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            layout = HomeLayout(l)
            rows = layout.arrange(allRows)
            cache.set(Json.encode(l), forKey: "x.layout")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
    }

    func refreshMyList(gen: Int, whoTag: String?) async {
        if let list = await dx("phone.myList") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            myList = list.compactMap { $0 as? JSON }.map(ListRow.init)
            cache.set(Json.encode(list), forKey: "x.myList")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
    }

    func refreshAiring(gen: Int, whoTag: String?) async {
        if let list = await dx("phone.airing") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            airing = list.compactMap { $0 as? JSON }.map(Airing.init)
            cache.set(Json.encode(list), forKey: "x.airing")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
        // Vera: a list still being built (just after a profile switch) comes when it's done (vera/patch.mjs section 29)
        veraAiringTask?.cancel()
        veraAiringTask = Task {
            for _ in 0..<8 {
                if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
                if let list = await dx("phone.veraAiringLater") as? [Any] {
                    if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
                    airing = list.compactMap { $0 as? JSON }.map(Airing.init)
                    cache.set(Json.encode(list), forKey: "x.airing")
                    if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
                    return
                }
            }
        }
    }

    func refreshBillboard(gen: Int, whoTag: String?) async {
        // the billboard and Because you watched fetch from the internet: they can take a few seconds
        // Vera (REV 90): always overwrite when viewer or Kids flag changed so Adult billboard never sticks on Kids Home
        if let list = await dx("phone.billboard") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            let mapped = list.compactMap { $0 as? JSON }.map(Title.init)
            if !mapped.isEmpty || billboard.isEmpty || veraBillboardViewer != whoTag {
                billboard = mapped
                veraBillboardViewer = whoTag
                cache.set(Json.encode(list), forKey: "x.billboard")
                if let whoTag { cache.set(whoTag, forKey: "x.billboardViewer") }
            }
        }
    }

    func refreshForYou(gen: Int, whoTag: String?) async {
        for _ in 0..<36 {
            if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
            if let answer = await dx("phone.forYou") as? JSON {
                guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
                let row = ListRow(answer)
                forYou = row.items.isEmpty ? nil : row
                cache.set(Json.encode([answer]), forKey: "x.forYou")
                if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
                return
            }
            try? await Task.sleep(for: .seconds(1.5))
        }
    }

    func removeFromContinue(_ id: String) { Task { await ask("dismiss", ["id": id]) } }

    func saveLayout(_ layout: HomeLayout) {
        self.layout = layout
        rows = layout.arrange(allRows)
        let data: JSON = ["order": layout.order, "hidden": Array(layout.hidden), "names": layout.names]
        Task {
            await dx("homeLayout.save", data)
            refreshExtras()
        }
    }
}
