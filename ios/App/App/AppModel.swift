import SwiftUI

// Where the app is: first-run setup, then home → setup → a spoken interview → feedback, with Settings
// alongside.

enum Screen: Equatable {
    case home
    case setup(Kind)
    case interview
    case feedback
    case settings
}

@MainActor
final class AppModel: ObservableObject {
    @Published var onboarding: Bool
    @Published var screen: Screen = .home
    @Published var sessions: [Session] = []
    /// The interview the feedback screen shows.
    @Published var shown: Session?
    /// What the setup screen opens with.
    @Published var prefill: Setup?
    /// A notice the settings screen opens with.
    @Published var settingsNotice: String?

    let interview = InterviewController()
    // The last setup used for each kind, so a second interview starts from the first one's answers.
    private var lastSetup: [Kind: Setup] = [:]

    init() {
        onboarding = !OnboardingStore.load().completed
        interview.onFinished = { [weak self] session in
            guard let self else { return }
            if let session { self.showFeedback(session) } else { self.home() }
        }
    }

    func home() {
        screen = .home
        Task { sessions = await SessionStore.shared.list() }
    }

    func newInterview(_ kind: Kind, prefill: Setup? = nil) {
        self.prefill = prefill ?? lastSetup[kind]
        screen = .setup(kind)
    }

    /// Checks the keys the chosen providers need; returns what's missing, or starts the interview.
    func start(_ setup: Setup) -> String? {
        if let missing = missingKey(SettingsStore.load()) { return "Add your \(missing) API key in Settings before you start." }
        lastSetup[setup.resolvedKind] = setup
        screen = .interview
        interview.start(setup)
        return nil
    }

    func resume(_ session: Session) {
        if let missing = missingKey(SettingsStore.load()) {
            return openSettings(notice: "Add your \(missing) API key to resume this interview.")
        }
        screen = .interview
        interview.resume(session)
    }

    func showFeedback(_ session: Session) {
        shown = session
        screen = .feedback
    }

    func reviewShown() {
        guard let shown else { return }
        screen = .interview
        interview.review(shown)
    }

    func delete(_ session: Session) {
        Task {
            try? await SessionStore.shared.remove(session.id)
            home()
        }
    }

    func openSettings(notice: String? = nil) {
        settingsNotice = notice
        screen = .settings
    }

    func finishOnboarding() {
        OnboardingStore.save(step: nil, completed: true)
        withAnimation(.easeOut(duration: 0.4)) { onboarding = false }
        home()
    }
}
