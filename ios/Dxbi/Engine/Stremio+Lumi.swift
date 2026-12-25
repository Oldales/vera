import Foundation
import Observation

/** Lumi's own state: how they look, which icon the app has (LaneState, Stremio.swift) */
@MainActor
@Observable
final class LumiLane: LaneState {
    func forget() {}
}
