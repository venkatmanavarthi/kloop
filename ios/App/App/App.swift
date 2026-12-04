import SwiftUI

@main
struct KrackLoopApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            if model.onboarding {
                OnboardingView().transition(.opacity)
            } else {
                MainView().transition(.opacity)
            }
        }
        .foregroundColor(Theme.fg)
        .tint(.white)
    }
}

struct MainView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("KrackLoop").font(.system(size: 17, weight: .semibold))
                Spacer()
                if model.screen != .settings && model.screen != .interview {
                    Button("Settings") { model.openSettings() }
                        .font(.system(size: 15, weight: .medium))
                        .foregroundColor(Theme.muted)
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)

            Group {
                switch model.screen {
                case .home: HomeView()
                case .setup(let kind): SetupView(kind: kind, prefill: model.prefill).id(kind)
                case .interview: InterviewView(controller: model.interview)
                case .feedback:
                    if let shown = model.shown { FeedbackView(session: shown).id(shown.id) }
                case .settings: SettingsView(notice: model.settingsNotice)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .onAppear { model.home() }
    }
}
