import Foundation
import Security

/**
 * The phone's Keychain, for what mustn't sit in UserDefaults (a plain file, copied into backups): the API keys typed
 * into Settings (Page.swift). Readable once the phone has been unlocked after a restart, only on this phone, never in
 * iCloud or moved to another device by a backup.
 */
enum Keychain {
    /** What a read found. "Couldn't read" (a phone not unlocked yet since it started) isn't "nothing there" */
    enum Found {
        case value(String)
        case nothing
        case failed(OSStatus)
    }

    private static let service = "com.oldales.vera.secrets"

    private static func query(_ account: String? = nil) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
        ]
        if let account { q[kSecAttrAccount as String] = account }
        return q
    }

    static func read(_ account: String) -> Found {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return .nothing }
        guard status == errSecSuccess else { return .failed(status) }
        guard let data = out as? Data, let text = String(data: data, encoding: .utf8) else { return .failed(errSecDecode) }
        return .value(text)
    }

    /** Saves [value], over the one there. errSecSuccess when it's kept */
    static func save(_ value: String, _ account: String) -> OSStatus {
        let kept: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query(account) as CFDictionary, kept as CFDictionary)
        guard status == errSecItemNotFound else { return status }
        return SecItemAdd(query(account).merging(kept) { _, new in new } as CFDictionary, nil)
    }

    /** errSecSuccess when it's gone (or was never there) */
    static func delete(_ account: String) -> OSStatus {
        let status = SecItemDelete(query(account) as CFDictionary)
        return status == errSecItemNotFound ? errSecSuccess : status
    }

    /** The names of everything kept here */
    static func accounts() -> [String] {
        var q = query()
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        guard status == errSecSuccess, let items = out as? [[String: Any]] else {
            if status != errSecItemNotFound { print("[dx.bi] Keychain list failed: \(status)") }
            return []
        }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }
    }
}
