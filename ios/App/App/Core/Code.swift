import Foundation

// The shared editor of a coding interview: the candidate's code, plus what the interviewer has put
// beside it (the problem, notes and examples, and comments pinned to lines). The same as the desktop
// app's src/core/code.ts; keep the two in step.

struct CodeComment: Codable, Equatable {
    var from: Int
    var to: Int
    var text: String
}

struct CodePad: Codable, Equatable {
    var language: String
    var text: String
    // The interviewer's notes, oldest first: the problem statement, examples, changed requirements.
    var notes: [String]
    // The interviewer's comments on lines of the candidate's code (1-based, inclusive).
    var comments: [CodeComment]
    // The output of the last run, when the language can run in the app (desktop only; kept for its sessions).
    var output: String?

    init(language: String = "Python", text: String = "", notes: [String] = [], comments: [CodeComment] = [], output: String? = nil) {
        self.language = language
        self.text = text
        self.notes = notes
        self.comments = comments
        self.output = output
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        language = (try? c.decodeIfPresent(String.self, forKey: .language)).flatMap { $0 } ?? "Python"
        text = (try? c.decodeIfPresent(String.self, forKey: .text)).flatMap { $0 } ?? ""
        notes = (try? c.decodeIfPresent([String].self, forKey: .notes)).flatMap { $0 } ?? []
        comments = (try? c.decodeIfPresent([CodeComment].self, forKey: .comments)).flatMap { $0 } ?? []
        output = try? c.decodeIfPresent(String.self, forKey: .output)
    }
}

// The languages the setup screen offers, as the desktop app lists them.
let codeLanguages = ["Python", "JavaScript", "TypeScript", "Java", "C++", "Go", "C#", "Rust", "Kotlin", "Swift", "Ruby"]

func emptyCode(_ language: String? = nil) -> CodePad { CodePad(language: language ?? "Python") }

// What the interviewer writes inside <board>…</board> during a coding interview. Every key is optional,
// and it comes from a model, so every field is checked before use.
struct CodeOps {
    struct Comment { var from: Any?; var to: Any?; var text: Any? }

    var note: String?
    // Starting code (a function signature, say). Only used while the editor is still empty.
    var starter: String?
    var comment: [Comment] = []
    // Clears the interviewer's earlier line comments, once they've been dealt with.
    var clearComments = false

    /// nil unless the JSON is an object.
    init?(json: String) {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        note = object["note"] as? String
        starter = object["starter"] as? String
        for item in object["comment"] as? [Any] ?? [] {
            let item = item as? [String: Any]
            comment.append(Comment(from: item?["from"], to: item?["to"], text: item?["text"]))
        }
        clearComments = jsTruthy(object["clear_comments"])
    }
}

/// JavaScript's Number(x) for a value from JSON: numbers, numeric strings, booleans; NaN otherwise.
private func jsNumberValue(_ value: Any?) -> Double {
    switch value {
    case let n as NSNumber: return n.doubleValue
    case let s as String:
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? 0 : Double(t) ?? .nan
    case nil, is NSNull: return value == nil ? .nan : 0
    default: return .nan
    }
}

private func jsTruthy(_ value: Any?) -> Bool {
    switch value {
    case let n as NSNumber: return n.doubleValue != 0 && !n.doubleValue.isNaN
    case let s as String: return !s.isEmpty
    case nil, is NSNull: return false
    default: return true
    }
}

/// JavaScript's Math.round: halves round up.
private func jsRound(_ x: Double) -> Double { (x + 0.5).rounded(.down) }

/// `x || fallback` for a number: NaN and 0 fall back.
private func orElse(_ x: Double, _ fallback: Double) -> Double { x.isNaN || x == 0 ? fallback : x }

private func trimEnd(_ s: String) -> String {
    var s = Substring(s)
    while let last = s.last, last.isWhitespace { s = s.dropLast() }
    return String(s)
}

/// Applies the interviewer's ops to a pad, returning a new pad.
func applyCodeOps(_ pad: CodePad, _ ops: CodeOps) -> CodePad {
    var next = pad
    if let note = ops.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty { next.notes.append(note) }
    if let starter = ops.starter, !starter.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
       next.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        next.text = trimEnd(starter) + "\n"
    }
    if ops.clearComments { next.comments = [] }
    let lines = Double(max(1, next.text.components(separatedBy: "\n").count))
    for c in ops.comment {
        let raw = jsNumberValue(c.from)
        if raw.isNaN || raw == 0 { continue }
        let from = min(lines, max(1, jsRound(raw)))
        let to = min(lines, max(from, jsRound(orElse(jsNumberValue(c.to), from))))
        let text = (c.text as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        next.comments.append(CodeComment(from: Int(from), to: Int(to), text: text))
    }
    return next
}

/// The editor as text, for the interviewer to read: numbered lines, so it can point at them.
func describeCode(_ pad: CodePad?) -> String {
    guard let pad, !pad.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        return "Editor (\(pad?.language ?? "code")): empty."
    }
    let lines = trimEnd(pad.text).components(separatedBy: "\n")
    let width = String(lines.count).count
    let numbered = lines.enumerated().map { i, line in
        let n = String(i + 1)
        return String(repeating: " ", count: width - n.count) + n + " | " + line
    }.joined(separator: "\n")
    var parts = ["Editor now (\(pad.language), \(lines.count) lines):\n\(numbered)"]
    if let output = pad.output { parts.append("Output of the candidate's last run:\n\(output.isEmpty ? "(no output)" : String(output.prefix(2000)))") }
    return parts.joined(separator: "\n")
}
