import SwiftUI

// The app's look, taken from the desktop app's stylesheet: near-black background, white type, quiet
// hairlines, and four tones for the readiness verdict.

extension Color {
    /// "#rrggbb" or "#rrggbbaa".
    init(hex: String) {
        var value: UInt64 = 0
        let text = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        Scanner(string: text).scanHexInt64(&value)
        let hasAlpha = text.count == 8
        let r = Double((value >> (hasAlpha ? 24 : 16)) & 0xff) / 255
        let g = Double((value >> (hasAlpha ? 16 : 8)) & 0xff) / 255
        let b = Double((value >> (hasAlpha ? 8 : 0)) & 0xff) / 255
        let a = hasAlpha ? Double(value & 0xff) / 255 : 1
        self.init(.sRGB, red: r, green: g, blue: b, opacity: a)
    }
}

enum Theme {
    static let bg = Color(hex: "#0a0a0a")
    static let fg = Color(hex: "#f5f5f5")
    static let muted = Color(hex: "#8a8a8a")
    static let dim = Color(hex: "#5c5c5c")
    static let surface = Color(hex: "#ffffff0a")
    static let line = Color(hex: "#ffffff1f")
    static let lineStrong = Color(hex: "#ffffff3d")
    static let good = Color(hex: "#8fd9a8")
    static let warn = Color(hex: "#ffb36b")
    static let bad = Color(hex: "#ff8a80")
    static let info = Color(hex: "#7cc4ff")
    static let errorText = Color(hex: "#ffb3ab")
}

extension Verdict {
    var title: String {
        switch self {
        case .needsWork: return "Needs more practice"
        case .gettingThere: return "Getting there"
        case .ready: return "Ready for the real thing"
        case .strong: return "Strong interview"
        }
    }

    var tone: Color {
        switch self {
        case .needsWork: return Theme.bad
        case .gettingThere: return Theme.warn
        case .ready: return Theme.good
        case .strong: return Theme.info
        }
    }

    // Position on the readiness meter, 1 to 4.
    var level: Int {
        switch self {
        case .needsWork: return 1
        case .gettingThere: return 2
        case .ready: return 3
        case .strong: return 4
        }
    }
}

// MARK: - Building blocks

struct PrimaryButtonStyle: ButtonStyle {
    var large = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: large ? 17 : 15, weight: .semibold))
            .foregroundColor(.black)
            .padding(.horizontal, large ? 24 : 18)
            .padding(.vertical, large ? 14 : 11)
            .background(Capsule().fill(Color.white.opacity(configuration.isPressed ? 0.8 : 1)))
    }
}

struct GhostButtonStyle: ButtonStyle {
    var tint: Color = Theme.fg
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 15, weight: .medium))
            .foregroundColor(tint)
            .padding(.horizontal, 18)
            .padding(.vertical, 11)
            .background(Capsule().strokeBorder(Theme.line, lineWidth: 1).background(Capsule().fill(configuration.isPressed ? Theme.surface : .clear)))
    }
}

struct Card<Content: View>: View {
    var tint: Color?
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(RoundedRectangle(cornerRadius: 14).fill(tint?.opacity(0.06) ?? Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(tint?.opacity(0.25) ?? Theme.line, lineWidth: 1))
    }
}

struct Label_: View {
    let text: String
    var optional = false
    var body: some View {
        HStack(spacing: 6) {
            Text(text.uppercased()).font(.system(size: 12, weight: .semibold)).kerning(0.6).foregroundColor(Theme.muted)
            if optional { Text("optional").font(.system(size: 12)).italic().foregroundColor(Theme.dim) }
        }
    }
}

struct ErrorText: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.system(size: 14))
            .foregroundColor(Theme.errorText)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 10).fill(Theme.bad.opacity(0.08)))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.bad.opacity(0.25)))
    }
}

/// A text field in the app's style.
struct Field: View {
    let placeholder: String
    @Binding var text: String
    var secure = false
    var lines: ClosedRange<Int>?
    var keyboard: UIKeyboardType = .default

    var body: some View {
        Group {
            if secure {
                SecureField("", text: $text, prompt: Text(placeholder).foregroundColor(Theme.dim))
            } else if let lines {
                TextField("", text: $text, prompt: Text(placeholder).foregroundColor(Theme.dim), axis: .vertical).lineLimit(lines)
            } else {
                TextField("", text: $text, prompt: Text(placeholder).foregroundColor(Theme.dim))
            }
        }
        .keyboardType(keyboard)
        .textInputAutocapitalization(secure || keyboard == .URL ? .never : .sentences)
        .autocorrectionDisabled(secure || keyboard == .URL)
        .font(.system(size: 16))
        .foregroundColor(Theme.fg)
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 10).fill(Theme.surface))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line))
    }
}

/// A row of mutually exclusive options.
struct Segmented<T: Hashable>: View {
    let options: [(T, String)]
    @Binding var selection: T
    var body: some View {
        HStack(spacing: 4) {
            ForEach(options, id: \.0) { value, title in
                Button { selection = value } label: {
                    Text(title)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(selection == value ? .black : Theme.fg)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 9)
                        .background(RoundedRectangle(cornerRadius: 8).fill(selection == value ? Color.white : .clear))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(4)
        .background(RoundedRectangle(cornerRadius: 11).fill(Theme.surface))
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(Theme.line))
    }
}
