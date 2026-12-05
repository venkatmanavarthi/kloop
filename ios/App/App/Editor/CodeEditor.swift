import SwiftUI
import UIKit

// The code itself: a plain-text editor with line numbers and the interviewer's comments as bands across
// the lines they point at. Lines never wrap, so line N is always one row and the numbers stay true to
// what the interviewer reads.

private enum Metrics {
    static let line: CGFloat = 20
    static let font = UIFont.monospacedSystemFont(ofSize: 14, weight: .regular)
    static let gutterFont = UIFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular)
    static let inset = UIEdgeInsets(top: 10, left: 10, bottom: 10, right: 16)
    static let comment = UIColor(red: 0xf5 / 255, green: 0xc4 / 255, blue: 0x51 / 255, alpha: 1)

    static var attributes: [NSAttributedString.Key: Any] {
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = line
        style.maximumLineHeight = line
        return [.font: font, .foregroundColor: UIColor(Theme.fg), .paragraphStyle: style]
    }
}

struct CodeEditor: UIViewRepresentable {
    @ObservedObject var model: CodePadModel
    var readOnly = false

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> CodeEditorView {
        let view = CodeEditorView(readOnly: readOnly)
        view.textView.delegate = context.coordinator
        context.coordinator.view = view
        view.onTab = { [weak coordinator = context.coordinator] outdent in coordinator?.indent(outdent) }
        return view
    }

    func updateUIView(_ view: CodeEditorView, context: Context) {
        let c = context.coordinator
        c.model = model
        if c.textId != model.textId {
            c.textId = model.textId
            view.setText(model.pad.text)
        }
        view.comments = model.pad.comments
        if c.scrollId != model.scrollId {
            c.scrollId = model.scrollId
            let line = model.scrollLine
            DispatchQueue.main.async { view.scroll(toLine: line) }
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var model: CodePadModel
        weak var view: CodeEditorView?
        var textId = -1
        var scrollId = 0

        init(model: CodePadModel) { self.model = model }

        private var indentUnit: String {
            switch model.pad.language {
            case "Go": return "\t"
            case "Python": return "    "
            default: return "  "
            }
        }

        func textViewDidChange(_ textView: UITextView) {
            view?.textChanged()
            model.edit(textView.text ?? "")
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            model.focused = true
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            model.focused = false
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            view?.gutter.setNeedsDisplay()
        }

        // Keep the line's indentation, and indent one more after an opening brace or a colon.
        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard text == "\n" else { return true }
            let value = textView.text as NSString
            let lineStart = value.lineRange(for: NSRange(location: range.location, length: 0)).location
            let before = value.substring(with: NSRange(location: lineStart, length: range.location - lineStart))
            let indent = String(before.prefix(while: { $0 == " " || $0 == "\t" }))
            let opens = before.range(of: #"[{\[(:]\s*$"#, options: .regularExpression) != nil
            textView.insertText("\n\(indent)\(opens ? indentUnit : "")")
            textViewDidChange(textView)
            return false
        }

        /// The accessory bar's tab keys: indent at the caret, or take one level off the current line.
        func indent(_ outdent: Bool) {
            guard let textView = view?.textView else { return }
            if !outdent {
                textView.insertText(indentUnit)
            } else {
                let value = textView.text as NSString
                let lineStart = value.lineRange(for: NSRange(location: textView.selectedRange.location, length: 0)).location
                let rest = value.substring(from: lineStart)
                let strip = rest.hasPrefix("\t") ? 1 : rest.prefix(4).prefix(while: { $0 == " " }).count
                guard strip > 0,
                      let start = textView.position(from: textView.beginningOfDocument, offset: lineStart),
                      let end = textView.position(from: start, offset: strip),
                      let range = textView.textRange(from: start, to: end) else { return }
                textView.replace(range, withText: "")
            }
            textViewDidChange(textView)
        }
    }
}

final class CodeEditorView: UIView {
    let textView: UITextView
    let gutter = Gutter()
    var onTab: ((Bool) -> Void)?
    private let placeholder = UILabel()
    private var bands: [UIView] = []

    var comments: [CodeComment] = [] {
        didSet { if comments != oldValue { layoutBands() } }
    }

    init(readOnly: Bool) {
        // TextKit 1: every line is exactly one fragment of a fixed height, so line numbers line up.
        textView = UITextView(usingTextLayoutManager: false)
        super.init(frame: .zero)
        backgroundColor = .clear

        textView.backgroundColor = .clear
        textView.isEditable = !readOnly
        textView.textContainerInset = Metrics.inset
        textView.textContainer.lineFragmentPadding = 0
        textView.textContainer.widthTracksTextView = false
        textView.textContainer.size = CGSize(width: 20_000, height: CGFloat.greatestFiniteMagnitude)
        textView.alwaysBounceHorizontal = false
        textView.showsHorizontalScrollIndicator = true
        textView.typingAttributes = Metrics.attributes
        textView.font = Metrics.font
        textView.textColor = UIColor(Theme.fg)
        textView.tintColor = UIColor(Theme.info)
        textView.keyboardType = .asciiCapable
        textView.keyboardAppearance = .dark
        textView.autocapitalizationType = .none
        textView.autocorrectionType = .no
        textView.spellCheckingType = .no
        textView.smartQuotesType = .no
        textView.smartDashesType = .no
        textView.smartInsertDeleteType = .no
        textView.accessibilityLabel = "Code editor"
        if !readOnly { textView.inputAccessoryView = accessoryBar() }

        placeholder.text = readOnly ? "" : "Write your code here, and talk it through as you go."
        placeholder.font = Metrics.font
        placeholder.textColor = UIColor(Theme.dim)
        placeholder.numberOfLines = 0
        textView.addSubview(placeholder)

        gutter.editor = self
        gutter.backgroundColor = .clear
        gutter.isOpaque = false
        gutter.contentMode = .redraw
        addSubview(gutter)
        addSubview(textView)
    }

    required init?(coder: NSCoder) { fatalError() }

    var lineCount: Int { max(1, (textView.text ?? "").components(separatedBy: "\n").count) }

    private var gutterWidth: CGFloat { CGFloat(max(2, String(lineCount).count)) * 8 + 18 }

    override func layoutSubviews() {
        super.layoutSubviews()
        let g = gutterWidth
        gutter.frame = CGRect(x: 0, y: 0, width: g, height: bounds.height)
        textView.frame = CGRect(x: g, y: 0, width: bounds.width - g, height: bounds.height)
        placeholder.frame = CGRect(x: Metrics.inset.left, y: Metrics.inset.top, width: max(0, textView.bounds.width - Metrics.inset.left - Metrics.inset.right), height: 44)
        placeholder.sizeToFit()
        layoutBands()
        gutter.setNeedsDisplay()
    }

    func setText(_ text: String) {
        textView.attributedText = NSAttributedString(string: text, attributes: Metrics.attributes)
        textView.typingAttributes = Metrics.attributes
        textChanged()
    }

    func textChanged() {
        placeholder.isHidden = !(textView.text ?? "").isEmpty
        setNeedsLayout()
        gutter.setNeedsDisplay()
    }

    func y(ofLine line: Int) -> CGFloat { Metrics.inset.top + CGFloat(line - 1) * Metrics.line }

    func scroll(toLine line: Int) {
        let maxY = max(0, textView.contentSize.height - textView.bounds.height + textView.adjustedContentInset.bottom)
        let target = min(maxY, max(0, y(ofLine: line - 2) - Metrics.inset.top))
        textView.setContentOffset(CGPoint(x: 0, y: target), animated: true)
    }

    // The interviewer's comments, as bands behind the lines they point at. They're inside the text view,
    // so they scroll with the code.
    private func layoutBands() {
        bands.forEach { $0.removeFromSuperview() }
        let width = max(textView.contentSize.width, textView.bounds.width) + 2000
        bands = comments.map { c in
            let band = UIView(frame: CGRect(x: -2, y: y(ofLine: c.from), width: width, height: CGFloat(c.to - c.from + 1) * Metrics.line))
            band.backgroundColor = Metrics.comment.withAlphaComponent(0.12)
            band.isUserInteractionEnabled = false
            let edge = UIView(frame: CGRect(x: 0, y: 0, width: 3, height: band.bounds.height))
            edge.backgroundColor = Metrics.comment
            band.addSubview(edge)
            textView.insertSubview(band, at: 0)
            return band
        }
        gutter.setNeedsDisplay()
    }

    // Tab and outdent, the symbols code needs most, and a key to put the keyboard away.
    private func accessoryBar() -> UIView {
        let bar = UIInputView(frame: CGRect(x: 0, y: 0, width: 320, height: 46), inputViewStyle: .keyboard)
        bar.allowsSelfSizing = true
        let scroll = UIScrollView()
        scroll.showsHorizontalScrollIndicator = false
        let stack = UIStackView()
        stack.axis = .horizontal
        stack.spacing = 6
        stack.alignment = .center
        func key(_ title: String, label: String? = nil, action: @escaping () -> Void) -> UIButton {
            var config = UIButton.Configuration.filled()
            config.title = title
            config.baseBackgroundColor = UIColor(white: 1, alpha: 0.14)
            config.baseForegroundColor = .white
            config.cornerStyle = .medium
            config.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 11, bottom: 6, trailing: 11)
            config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attrs in
                var a = attrs
                a.font = UIFont.monospacedSystemFont(ofSize: 16, weight: .medium)
                return a
            }
            let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
            button.accessibilityLabel = label ?? title
            return button
        }
        stack.addArrangedSubview(key("⇥", label: "Indent") { [weak self] in self?.onTab?(false) })
        stack.addArrangedSubview(key("⇤", label: "Outdent") { [weak self] in self?.onTab?(true) })
        for symbol in ["(", ")", "{", "}", "[", "]", ":", "=", "<", ">", "\"", "'", "_", "+", "-", "*", "/", "#", ";", "!", "&", "|"] {
            stack.addArrangedSubview(key(symbol) { [weak self] in
                guard let textView = self?.textView else { return }
                textView.insertText(symbol)
                textView.delegate?.textViewDidChange?(textView)
            })
        }
        var done = UIButton.Configuration.plain()
        done.image = UIImage(systemName: "keyboard.chevron.compact.down")
        done.baseForegroundColor = .white
        let hide = UIButton(configuration: done, primaryAction: UIAction { [weak self] _ in self?.textView.resignFirstResponder() })
        hide.accessibilityLabel = "Hide keyboard"

        scroll.addSubview(stack)
        bar.addSubview(scroll)
        bar.addSubview(hide)
        for v in [scroll, stack, hide] as [UIView] { v.translatesAutoresizingMaskIntoConstraints = false }
        NSLayoutConstraint.activate([
            hide.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -6),
            hide.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            hide.widthAnchor.constraint(equalToConstant: 44),
            scroll.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: hide.leadingAnchor, constant: -4),
            scroll.topAnchor.constraint(equalTo: bar.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: bar.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -8),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            stack.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
        ])
        return bar
    }

    /// The line numbers, drawn to follow the text's scroll position.
    final class Gutter: UIView {
        weak var editor: CodeEditorView?

        override func draw(_ rect: CGRect) {
            guard let editor else { return }
            let offset = editor.textView.contentOffset.y
            let count = editor.lineCount
            let commented = Set(editor.comments.flatMap { Array($0.from...max($0.from, $0.to)) })
            // Line the numbers' baselines up with the code's: TextKit puts a tall line's extra height above the text.
            let top = Metrics.line - abs(Metrics.font.descender) - Metrics.gutterFont.ascender
            let first = max(1, Int((offset - Metrics.inset.top) / Metrics.line))
            let last = min(count, first + Int(bounds.height / Metrics.line) + 2)
            guard first <= last else { return }
            let style = NSMutableParagraphStyle()
            style.alignment = .right
            for n in first...last {
                let y = editor.y(ofLine: n) - offset + top
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: Metrics.gutterFont,
                    .foregroundColor: commented.contains(n) ? Metrics.comment : UIColor(Theme.dim),
                    .paragraphStyle: style,
                ]
                NSString(string: String(n)).draw(in: CGRect(x: 0, y: y, width: bounds.width - 8, height: Metrics.line), withAttributes: attrs)
            }
        }
    }
}
