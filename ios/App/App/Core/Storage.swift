import Foundation
import Security

// Where the app keeps things. The same places the web-view app used, so an update keeps everything:
//  - API keys in the keychain, this device only (never synced to iCloud or put in backups).
//  - Settings, interview history and onboarding progress as JSON files in Application Support/KrackLoop,
//    each written in one step, so a crash never leaves one half written.

enum Keychain {
    private static let service = "com.krackloop.app.api-keys"

    private static func query(_ name: KeyName) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: name.rawValue,
        ]
    }

    static func get(_ name: KeyName) -> String? {
        var q = query(name)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data, let value = String(data: data, encoding: .utf8), !value.isEmpty else { return nil }
        return value
    }

    /// An empty value removes the saved key.
    static func set(_ name: KeyName, _ value: String) throws {
        let q = query(name)
        SecItemDelete(q as CFDictionary)
        guard !value.isEmpty else { return }
        var item = q
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status != errSecSuccess { throw AppError("Couldn't save the key in the keychain (\(status)).") }
    }
}

enum AppFiles {
    static func url(_ name: String) throws -> URL {
        let folder = try FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("KrackLoop", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(name)
    }

    static func read(_ name: String) -> Data? {
        guard let url = try? url(name) else { return nil }
        return try? Data(contentsOf: url)
    }

    static func write(_ name: String, _ data: Data) throws {
        try data.write(to: try url(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

// MARK: - Settings

enum SettingsStore {
    private static let file = "settings.json"

    static func load() -> Settings {
        guard let data = AppFiles.read(file), let settings = try? JSONDecoder().decode(Settings.self, from: data) else { return Settings() }
        return settings
    }

    static func save(_ settings: Settings) throws {
        var clean = settings
        let trim: ([String: String]) -> [String: String] = { record in
            record.compactMapValues { value in
                let t = value.trimmingCharacters(in: .whitespacesAndNewlines)
                return t.isEmpty ? nil : t
            }
        }
        clean.models = trim(settings.models)
        clean.voices = trim(settings.voices)
        clean.ollamaUrl = settings.ollamaUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try AppFiles.write(file, try encoder.encode(clean))
    }

    static func keyState(_ name: KeyName) -> KeyState { Keychain.get(name) == nil ? .missing : .saved }
}

// MARK: - Interview history

/// Every change reads, edits and writes the history as one step on this actor, so two changes (a
/// debounced whiteboard save and a delete, say) can never interleave and undo each other.
actor SessionStore {
    static let shared = SessionStore()
    private let file = "sessions.json"
    private let keep = 200

    /// Decoded one record at a time, so one record this version can't read doesn't lose the rest.
    private struct Lenient: Decodable {
        let session: Session?
        init(from decoder: Decoder) throws { session = try? Session(from: decoder) }
    }

    func list() -> [Session] {
        guard let data = AppFiles.read(file), let saved = try? JSONDecoder().decode([Lenient].self, from: data) else { return [] }
        return saved.compactMap(\.session)
    }

    private func write(_ sessions: [Session]) throws {
        try AppFiles.write(file, try JSONEncoder().encode(sessions))
    }

    func save(_ session: Session) throws {
        var sessions = list().filter { $0.id != session.id }
        sessions.insert(session, at: 0)
        sessions.sort { $0.startedAt > $1.startedAt }
        try write(Array(sessions.prefix(keep)))
    }

    func remove(_ id: String) throws {
        try write(list().filter { $0.id != id })
    }
}

// MARK: - First-run setup

// Shown until it's finished or skipped through, and resumed at the step it was left on.
enum OnboardingStore {
    private static let file = "onboarding.json"
    private struct State: Codable { var step: String?; var completed: Bool }

    static func load() -> (completed: Bool, step: String?) {
        guard let data = AppFiles.read(file), let state = try? JSONDecoder().decode(State.self, from: data) else { return (false, nil) }
        return (state.completed, state.step)
    }

    static func save(step: String?, completed: Bool) {
        try? AppFiles.write(file, try JSONEncoder().encode(State(step: step, completed: completed)))
    }
}
