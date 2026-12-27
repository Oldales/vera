import Foundation
import Observation
import UIKit
import UserNotifications

/**
 * Until when this Vera opens. An app installed with SideStore, AltStore or Sideloadly is signed for some days (7 with a free
 * Apple Account) and has to be refreshed before they're over. The date is in the profile it was signed with, which comes
 * with the app: a refresh installs Vera again, with a new one. There is none in the simulator.
 */
struct Signing: Equatable, Sendable {
    var expires: Date
    /** How many days it's signed for each time */
    var days: Int

    /** From an `embedded.mobileprovision`: a signed file with a property list inside */
    static func read(_ profile: Data) -> Signing? {
        guard let start = profile.range(of: Data("<?xml".utf8)),
              let end = profile.range(of: Data("</plist>".utf8), in: start.lowerBound..<profile.endIndex) else { return nil }
        let list = Data(profile[start.lowerBound..<end.upperBound])
        guard let o = (try? PropertyListSerialization.propertyList(from: list, format: nil)) as? [String: Any],
              let expires = o["ExpirationDate"] as? Date else { return nil }
        let made = o["CreationDate"] as? Date
        let days = o["TimeToLive"] as? Int ?? made.map { Int((expires.timeIntervalSince($0) / 86_400).rounded()) }
        // (not known: as an account that signs for a year, which isn't asked about reminders)
        return Signing(expires: expires, days: days ?? 365)
    }

    @MainActor
    static func ofThisApp() -> Signing? {
        #if DEBUG && targetEnvironment(simulator)
        if let fixture = VeraFixture.current {
            guard fixture.has("dx", method: "vera.signing"), let o = fixture.answer("dx", ["method": "vera.signing"]) as? JSON else { return nil }
            return Signing(expires: Date().addingTimeInterval(o.double("hours") * 3600), days: o.int("days"))
        }
        #endif
        return Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision").flatMap { try? Data(contentsOf: $0) }.flatMap(read)
    }
}

/** When to remind, and what comes by itself (vera/proofs/RefreshReminderSpec.lean) */
enum RefreshRules {
    enum Notice { case none, due, question }

    static let day: TimeInterval = 24 * 60 * 60
    static let soon = 2 * day

    /** A moment at night moves to the evening before it */
    static func awake(_ moment: Date, _ calendar: Calendar = .current) -> Date {
        let hour = calendar.component(.hour, from: moment)
        if (9..<21).contains(hour) { return moment }
        let date = hour < 9 ? calendar.date(byAdding: .day, value: -1, to: moment) ?? moment : moment
        return calendar.date(bySettingHour: 20, minute: 0, second: 0, of: date) ?? moment
    }

    /** A day before it runs out, and once more three hours before */
    static func planned(expires: Date, now: Date, _ calendar: Calendar = .current) -> [Date] {
        [day, 3 * 60 * 60].map { awake(expires.addingTimeInterval(-$0), calendar) }.filter { $0 > now }
    }

    static func notice(_ signing: Signing, now: Date, toldFor: Date?, asked: Bool, remindersOn: Bool) -> Notice {
        let left = signing.expires.timeIntervalSince(now)
        if left <= 0 { return .none }
        if left <= soon, toldFor != signing.expires { return .due }
        if signing.days <= 30, !asked, !remindersOn { return .question }
        return .none
    }

    /** "Thursday"; further away than a week can name, "8 January" */
    static func dayText(_ date: Date, now: Date, _ calendar: Calendar = .current) -> String {
        let away = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
        return away < 7 ? date.formatted(.dateTime.weekday(.wide)) : date.formatted(.dateTime.day().month(.wide))
    }

    static func leftText(_ left: TimeInterval) -> String {
        let hours = Int(left / 3600)
        if hours < 1 { return left > 0 ? "Less than an hour left" : "Run out" }
        if hours < 48 { return hours == 1 ? "1 hour left" : "\(hours) hours left" }
        return "\(hours / 24) days left"
    }
}

/** Reminders to refresh Vera, as iOS notifications: planned again each time Vera opens, from the date it's signed for then */
@MainActor
@Observable
final class RefreshReminder {
    static let shared = RefreshReminder()

    enum Permission { case unknown, allowed, denied }

    let signing: Signing?
    private(set) var permission = Permission.unknown
    private(set) var wanted: Bool
    /** Someone asked for the sheet: a tap on a reminder, or Profile's row (RefreshSheet takes it) */
    var asked = false

    /** Asked for, and iOS lets them through */
    var on: Bool { wanted && permission == .allowed }
    /** For Profile's row */
    var soon: Bool { signing.map { $0.expires.timeIntervalSinceNow <= RefreshRules.soon } ?? false }

    @ObservationIgnored private let defaults = UserDefaults.standard
    nonisolated private static let ids = ["vera.refresh.1", "vera.refresh.2"]

    private init() {
        signing = Signing.ofThisApp()
        wanted = defaults.bool(forKey: "refresh.wanted")
    }

    nonisolated static func isOurs(_ id: String) -> Bool { ids.contains(id) }

    // MARK: - What comes by itself

    func notice() -> RefreshRules.Notice {
        guard let signing else { return .none }
        return RefreshRules.notice(
            signing, now: Date(), toldFor: defaults.object(forKey: "refresh.toldFor") as? Date,
            asked: defaults.bool(forKey: "refresh.asked"), remindersOn: wanted
        )
    }

    /** The sheet is on screen. It offers reminders too, so nobody is asked about those again */
    func shown() {
        defaults.set(true, forKey: "refresh.asked")
        if soon { defaults.set(signing?.expires, forKey: "refresh.toldFor") }
    }

    // MARK: - Reminders

    /** iOS asks once whether Vera may notify; after a no, only its Settings change that */
    func turnOn() async {
        wanted = true
        defaults.set(true, forKey: "refresh.wanted")
        if !madeUp { _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) }
        await freshen(answered: true)
    }

    func turnOff() {
        wanted = false
        defaults.set(false, forKey: "refresh.wanted")
        guard !madeUp else { return }
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: Self.ids)
    }

    /** What iOS allows now, and the reminders for the date Vera is signed for now */
    func freshen(answered: Bool = false) async {
        guard let signing else { return }
        #if DEBUG && targetEnvironment(simulator)
        if let fixture = VeraFixture.current {
            // (a test's made-up iPhone answers iOS's question with this, and is never really asked)
            let says = (fixture.answer("dx", ["method": "vera.signing"]) as? JSON)?.text("notifications")
            if answered { permission = says == "denied" ? .denied : .allowed }
            return
        }
        #endif
        let center = UNUserNotificationCenter.current()
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: permission = .unknown
        case .denied: permission = .denied
        default: permission = .allowed
        }
        center.removePendingNotificationRequests(withIdentifiers: Self.ids)
        // (refreshed since: what's still in Notification Centre tells of a day that no longer counts)
        if defaults.object(forKey: "refresh.plannedFor") as? Date != signing.expires {
            center.removeDeliveredNotifications(withIdentifiers: Self.ids)
            defaults.set(signing.expires, forKey: "refresh.plannedFor")
        }
        guard on else { return }
        let now = Date()
        for (id, moment) in zip(Self.ids, RefreshRules.planned(expires: signing.expires, now: now)) {
            let words = UNMutableNotificationContent()
            words.title = "Refresh Vera before \(RefreshRules.dayText(signing.expires, now: moment)), \(signing.expires.formatted(date: .omitted, time: .shortened))"
            // (SideStore may have done it since, without Vera being opened)
            words.body = "After that it won't open until you refresh it in SideStore. Already done? Then you're all set."
            words.sound = .default
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, moment.timeIntervalSince(now)), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: id, content: words, trigger: trigger))
        }
    }

    private var madeUp: Bool {
        #if DEBUG && targetEnvironment(simulator)
        return VeraFixture.current != nil
        #else
        return false
        #endif
    }
}
