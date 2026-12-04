import Foundation

// The language model behind the interviewer, behind two calls: one structured answer (the plan, the
// review) and one streamed spoken line. Anthropic is called on its Messages API (there is no official
// Swift SDK, so this is plain HTTP); every other provider speaks the OpenAI chat completions API, so one
// implementation covers them all with a different base URL.

// "system" messages are notes for the model between turns (the interview clock), not things the
// candidate said.
struct Message {
    enum Role: String { case user, assistant, system }
    let role: Role
    let content: String
}

enum HTTP {
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.default
        // A full 45-minute review can take minutes to write.
        configuration.timeoutIntervalForRequest = 300
        configuration.timeoutIntervalForResource = 1800
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }()

    static func post(_ url: URL, headers: [String: String], body: Data) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        request.httpBody = body
        return request
    }

    /// The first part of an error body, for the message shown to the candidate.
    static func detail(_ bytes: URLSession.AsyncBytes, limit: Int = 300) async -> String {
        var data = Data()
        do {
            for try await byte in bytes {
                data.append(byte)
                if data.count >= 4096 { break }
            }
        } catch {}
        return String(String(decoding: data, as: UTF8.self).prefix(limit))
    }
}

enum LLM {
    private struct Model {
        let provider: LlmProvider
        let name: String
        let url: String
        let key: KeyName?
        let model: String
    }

    private static func current() -> Model {
        let settings = SettingsStore.load()
        let p = preset(settings.llm)
        let url = settings.llm == .ollama && !settings.ollamaUrl.isEmpty
            ? settings.ollamaUrl.replacingOccurrences(of: #"/+$"#, with: "", options: .regularExpression)
            : p.url
        return Model(provider: settings.llm, name: p.name, url: url, key: p.key, model: settings.model(for: settings.llm) ?? p.model)
    }

    /// One answer that must match the schema (a JSON Schema, serialized).
    static func generate<T: Decodable>(system: String, content: String, schema: String, effort: String) async throws -> T {
        let m = current()
        do {
            let text = m.provider == .anthropic
                ? try await anthropicGenerate(m, system: system, content: content, schema: schema, effort: effort)
                : try await compatGenerate(m, system: system, content: content, schema: schema)
            guard let data = jsonObjectText(text)?.data(using: .utf8), let value = try? JSONDecoder().decode(T.self, from: data) else {
                throw AppError(m.provider == .anthropic
                    ? "Claude's reply was cut off. Try again."
                    : "\(m.name)'s reply didn't have everything needed. Try again, or pick a stronger model in Settings.")
            }
            return value
        } catch {
            throw explain(error, m)
        }
    }

    /// Streams one reply as text deltas. Cancelling the consuming task cancels the request.
    static func stream(system: String, messages: [Message]) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let m = current()
                do {
                    if m.provider == .anthropic {
                        try await anthropicStream(m, system: system, messages: messages) { continuation.yield($0) }
                    } else {
                        try await compatStream(m, system: system, messages: messages) { continuation.yield($0) }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: Task.isCancelled ? CancellationError() : explain(error, m))
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    // MARK: Errors

    // Turns provider failures into sentences the candidate can act on.
    private static func explain(_ error: Error, _ m: Model) -> Error {
        if error is CancellationError { return error }
        let where_ = m.provider == .ollama ? "Ollama" : m.name
        let status = (error as? AppError)?.status
        if status == 401 || status == 403 { return AppError("\(where_) rejected the API key. Check it in Settings.") }
        if status == 429 { return AppError("\(where_) is busy or rate limiting right now. Try again in a moment.") }
        if status == 404 { return AppError("\(where_) doesn't know the model \"\(m.model)\". Check the model name in Settings.") }
        if let urlError = error as? URLError, urlError.code != .cancelled {
            return AppError(m.provider == .ollama ? "Couldn't reach Ollama at \(m.url). Is it running?" : "Couldn't reach \(where_). Check your internet connection.")
        }
        return error
    }

    private static func requireKey(_ m: Model) throws -> String? {
        guard let name = m.key else { return nil }
        guard let key = Keychain.get(name) else { throw AppError("Add your \(m.name) API key in Settings.") }
        return key
    }

    /// The outermost JSON object in a reply (some models wrap it in prose or a code fence).
    private static func jsonObjectText(_ text: String) -> String? {
        guard let start = text.firstIndex(of: "{"), let end = text.lastIndex(of: "}"), start <= end else { return nil }
        return String(text[start...end])
    }

    // MARK: Anthropic

    private static func anthropicRequest(_ m: Model, key: String, body: JSON) -> URLRequest {
        HTTP.post(URL(string: "\(m.url)/messages")!, headers: [
            "content-type": "application/json",
            "accept": "text/event-stream",
            "x-api-key": key,
            "anthropic-version": "2026-10-21",
            // If a safety classifier declines, Anthropic re-runs the request on a suitable fallback model.
            "anthropic-beta": "server-side-fallback-2026-07-01",
        ], body: body.data)
    }

    private struct SSEEvent: Decodable {
        struct Delta: Decodable { let type: String?; let text: String?; let stop_reason: String? }
        struct APIError: Decodable { let type: String?; let message: String? }
        let type: String
        let delta: Delta?
        let error: APIError?
    }

    /// Reads a Messages API event stream, passing each text delta on. Returns the stop reason.
    private static func readAnthropic(_ request: URLRequest, onText: (String) -> Void) async throws -> String? {
        let (bytes, response) = try await HTTP.session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            let detail = await HTTP.detail(bytes)
            let message = (try? JSONDecoder().decode([String: SSEEvent.APIError].self, from: Data(detail.utf8)))?["error"]?.message ?? detail
            throw AppError("Anthropic error \(status): \(message)".trimmingCharacters(in: .whitespaces), status: status)
        }
        var stop: String?
        for try await line in bytes.lines {
            guard line.hasPrefix("data:") else { continue }
            guard let event = try? JSONDecoder().decode(SSEEvent.self, from: Data(line.dropFirst(5).utf8)) else { continue }
            switch event.type {
            case "content_block_delta":
                if event.delta?.type == "text_delta", let text = event.delta?.text { onText(text) }
            case "message_delta":
                if let reason = event.delta?.stop_reason { stop = reason }
            case "error":
                let type = event.error?.type ?? ""
                let status = type == "rate_limit_error" || type == "overloaded_error" ? 429 : nil
                throw AppError("Anthropic error: \(event.error?.message ?? "the reply stopped")", status: status)
            default:
                break
            }
        }
        return stop
    }

    // Streamed, since a 45-minute review can be long.
    private static func anthropicGenerate(_ m: Model, system: String, content: String, schema: String, effort: String) async throws -> String {
        let key = try requireKey(m)!
        let body = JSON.object([
            ("model", .string(m.model)),
            ("max_tokens", .number(32000)),
            ("system", .string(system)),
            ("messages", .array([.object([("role", .string("user")), ("content", .string(content))])])),
            ("output_config", .object([("effort", .string(effort)), ("format", .object([("type", .string("json_schema")), ("schema", .raw(schema))]))])),
            ("fallbacks", .string("default")),
            ("stream", .bool(true)),
        ])
        var text = ""
        let stop = try await readAnthropic(anthropicRequest(m, key: key, body: body)) { text += $0 }
        if stop == "refusal" { throw AppError("Claude declined this request.") }
        if stop == "max_tokens" { throw AppError("Claude's reply was cut off. Try again.") }
        return text
    }

    private static func anthropicStream(_ m: Model, system: String, messages: [Message], onText: (String) -> Void) async throws {
        let key = try requireKey(m)!
        let body = JSON.object([
            ("model", .string(m.model)),
            ("max_tokens", .number(2000)),
            ("system", .string(system)),
            ("messages", .array(messages.map { .object([("role", .string($0.role.rawValue)), ("content", .string($0.content))]) })),
            // Low effort and a cached prefix keep time-to-first-sentence short, even late in a long interview.
            ("output_config", .object([("effort", .string("low"))])),
            ("cache_control", .object([("type", .string("ephemeral"))])),
            ("fallbacks", .string("default")),
            ("stream", .bool(true)),
        ])
        let stop = try await readAnthropic(anthropicRequest(m, key: key, body: body), onText: onText)
        if stop == "refusal" { throw AppError("Claude declined to continue this interview.") }
    }

    // MARK: OpenAI-compatible

    // Not every provider accepts system messages mid-conversation, so each clock note joins the
    // candidate's message before it, marked as a note.
    private static func chatMessages(system: String, _ messages: [Message]) -> [(role: String, content: String)] {
        var out: [(role: String, content: String)] = [("system", system)]
        for message in messages {
            if message.role == .system {
                let note = "[System note, not said by the candidate: \(message.content)]"
                if out[out.count - 1].role == "user" { out[out.count - 1].content += "\n\n\(note)" } else { out.append(("user", note)) }
            } else {
                out.append((message.role.rawValue, message.content))
            }
        }
        return out
    }

    private static func encode(_ messages: [(role: String, content: String)]) -> JSON {
        .array(messages.map { .object([("role", .string($0.role)), ("content", .string($0.content))]) })
    }

    private static func post(_ m: Model, _ fields: [(String, JSON)]) async throws -> URLSession.AsyncBytes {
        let key = try requireKey(m)
        var headers = ["Content-Type": "application/json"]
        if let key { headers["Authorization"] = "Bearer \(key)" }
        // OpenRouter shows this on its dashboard; harmless elsewhere.
        if m.provider == .openrouter { headers["X-Title"] = "KrackLoop" }
        guard let url = URL(string: "\(m.url)/chat/completions"), url.scheme != nil else {
            throw AppError("The \(m.name) address isn't a valid URL. Check it in Settings.")
        }
        let body = JSON.object([("model", .string(m.model))] + fields)
        let (bytes, response) = try await HTTP.session.bytes(for: HTTP.post(url, headers: headers, body: body.data))
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let detail = await HTTP.detail(bytes)
            throw AppError("\(m.name) error \(status)\(detail.isEmpty ? "" : ": \(detail)")", status: status)
        }
        return bytes
    }

    private struct Completion: Decodable {
        struct Choice: Decodable {
            struct Body: Decodable { let content: String?; let refusal: String? }
            let message: Body?
            let delta: Body?
            let finish_reason: String?
        }
        let choices: [Choice]?
    }

    private static func compatGenerate(_ m: Model, system: String, content: String, schema: String) async throws -> String {
        var messages: [(role: String, content: String)] = [("system", system), ("user", content)]
        let bytes: URLSession.AsyncBytes
        do {
            bytes = try await post(m, [
                ("messages", encode(messages)),
                ("response_format", .object([("type", .string("json_schema")), ("json_schema", .object([("name", .string("result")), ("strict", .bool(true)), ("schema", .raw(schema))]))])),
            ])
        } catch let error as AppError where error.status == 400 {
            // Some models (often local ones) don't support JSON schemas: ask for the shape in words instead.
            messages[0].content += "\n\nReply with only a JSON object, no other text, matching this JSON Schema:\n\(schema)"
            bytes = try await post(m, [("messages", encode(messages))])
        }
        var data = Data()
        for try await byte in bytes { data.append(byte) }
        let choice = (try? JSONDecoder().decode(Completion.self, from: data))?.choices?.first
        if choice?.message?.refusal != nil || choice?.finish_reason == "content_filter" { throw AppError("\(m.name) declined this request.") }
        if choice?.finish_reason == "length" { throw AppError("\(m.name)'s reply was cut off. Try again.") }
        guard let text = choice?.message?.content, jsonObjectText(text) != nil else {
            throw AppError("The model's reply wasn't the expected format. Try again.")
        }
        return text
    }

    private static func compatStream(_ m: Model, system: String, messages: [Message], onText: (String) -> Void) async throws {
        let bytes = try await post(m, [("messages", encode(chatMessages(system: system, messages))), ("stream", .bool(true))])
        var finish: String?
        for try await line in bytes.lines {
            let data = line.trimmingCharacters(in: .whitespaces)
            guard data.hasPrefix("data:") else { continue }
            let payload = data.dropFirst(5).trimmingCharacters(in: .whitespaces)
            if payload == "[DONE]" { continue }
            // A keep-alive or a garbled line shouldn't end the whole reply.
            guard let event = try? JSONDecoder().decode(Completion.self, from: Data(payload.utf8)), let choice = event.choices?.first else { continue }
            if let delta = choice.delta?.content, !delta.isEmpty { onText(delta) }
            if let reason = choice.finish_reason { finish = reason }
        }
        if finish == "content_filter" { throw AppError("\(m.name) declined to continue this interview.") }
    }
}
