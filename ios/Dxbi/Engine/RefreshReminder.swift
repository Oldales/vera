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

/** iOS's notifications, as much of them as reminders need (NoticesTests has a made-up one) */
@MainActor
protocol ReminderCentre {
    /** iOS asks once whether Vera may notify; after a no, only its Settings change that */
    func ask() async
    func permission() async -> RefreshReminder.Permission
    func add(_ id: String, title: String, body: String, at moment: Date) async
    /** Not shown yet */
    func removePlanned(_ ids: [String])
    /** Still in Notification Centre */
    func removeShown(_ ids: [String])
}

struct PhoneReminderCentre: ReminderCentre {
    private var center: UNUserNotificationCenter { .current() }

    func ask() async { _ = try? await center.requestAuthorization(options: [.alert, .sound]) }

    func permission() async -> RefreshReminder.Permission {
        switch await center.notificationSettings().authorizationStatus {
        case .notDetermined: .unknown
        case .denied: .denied
        default: .allowed
        }
    }

    func add(_ id: String, title: String, body: String, at moment: Date) async {
        let words = UNMutableNotificationContent()
        words.title = title
        words.body = body
        words.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, moment.timeIntervalSinceNow), repeats: false)
        try? await center.add(UNNotificationRequest(identifier: id, content: words, trigger: trigger))
    }

    func removePlanned(_ ids: [String]) { center.removePendingNotificationRequests(withIdentifiers: ids) }
    func removeShown(_ ids: [String]) { center.removeDeliveredNotifications(withIdentifiers: ids) }
}

#if DEBUG && targetEnvironment(simulator)
/** A test's made-up iPhone: it answers iOS's question from the fixture, and never really asks or notifies */
private final class FixtureReminderCentre: ReminderCentre {
    private var answer = RefreshReminder.Permission.unknown

    func ask() async {
        let says = (VeraFixture.current?.answer("dx", ["method": "vera.signing"]) as? JSON)?.text("notifications")
        answer = says == "denied" ? .denied : .allowed
    }

    func permission() async -> RefreshReminder.Permission { answer }
    func add(_ id: String, title: String, body: String, at moment: Date) async {}
    func removePlanned(_ ids: [String]) {}
    func removeShown(_ ids: [String]) {}
}
#endif

/** Reminders to refresh Vera, as iOS notifications: planned again each time Vera opens, from the date it's signed for then */
@MainActor
@Observable
final class RefreshReminder {
    static let shared: RefreshReminder = {
        #if DEBUG && targetEnvironment(simulator)
        if VeraFixture.current != nil { return RefreshReminder(signing: Signing.ofThisApp(), centre: FixtureReminderCentre(), defaults: .standard) }
        #endif
        return RefreshReminder(signing: Signing.ofThisApp(), centre: PhoneReminderCentre(), defaults: .standard)
    }()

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

    @ObservationIgnored private let centre: any ReminderCentre
    @ObservationIgnored private let defaults: UserDefaults
    nonisolated private static let ids = ["vera.refresh.1", "vera.refresh.2"]

    init(signing: Signing?, centre: any ReminderCentre, defaults: UserDefaults) {
        self.signing = signing
        self.centre = centre
        self.defaults = defaults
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

    func turnOn() async {
        wanted = true
        defaults.set(true, forKey: "refresh.wanted")
        await centre.ask()
        await freshen()
    }

    func turnOff() {
        wanted = false
        defaults.set(false, forKey: "refresh.wanted")
        centre.removePlanned(Self.ids)
    }

    /** What iOS allows now, and the reminders for the date Vera is signed for now */
    func freshen() async {
        guard let signing else { return }
        permission = await centre.permission()
        centre.removePlanned(Self.ids)
        // (refreshed since: what's still in Notification Centre tells of a day that no longer counts)
        if defaults.object(forKey: "refresh.plannedFor") as? Date != signing.expires {
            centre.removeShown(Self.ids)
            defaults.set(signing.expires, forKey: "refresh.plannedFor")
        }
        for (id, moment) in zip(Self.ids, RefreshRules.planned(expires: signing.expires, now: Date())) where on {
            await centre.add(
                id,
                title: "Refresh Vera before \(RefreshRules.dayText(signing.expires, now: moment)), \(signing.expires.formatted(date: .omitted, time: .shortened))",
                // (SideStore may have done it since, without Vera being opened. Vera can't see SideStore's own date, and
                // once that runs out it takes the computer again: Refresh All does both)
                body: "In SideStore, open My Apps and tap Refresh All. That keeps SideStore working too. Already done? Then you're all set.",
                at: moment
            )
        }
        // (turned off while iOS was still taking one)
        if !on { centre.removePlanned(Self.ids) }
    }
}
