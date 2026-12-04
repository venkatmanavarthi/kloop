import Capacitor
import Foundation
import Security
import UIKit

// The native half of src/mobile/native.ts: what the shared interview code needs from iOS.
//  - API keys live in the keychain, this device only (never synced to iCloud or put in backups).
//  - Settings and interview history are files in Application Support, written atomically.
//  - Provider calls run on URLSession, so CORS doesn't apply, and response bodies stream back to the
//    page chunk by chunk (the interviewer's first sentence is spoken while the rest is being written).
//  - The screen stays awake for the length of an interview.
@objc(KrackLoopNative)
public class KrackLoopNative: CAPPlugin, CAPBridgedPlugin, URLSessionDataDelegate {
    public let identifier = "KrackLoopNative"
    public let jsName = "KrackLoopNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "keychainGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keychainSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keychainDelete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fileRead", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fileWrite", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpRequest", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "httpCancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keepAwake", returnType: CAPPluginReturnPromise),
    ]

    // MARK: Keychain

    private static let keychainService = "com.krackloop.app.api-keys"

    private func keychainQuery(_ name: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: name,
        ]
    }

    @objc func keychainGet(_ call: CAPPluginCall) {
        guard let name = call.getString("name") else { return call.reject("Missing name") }
        var query = keychainQuery(name)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) {
            call.resolve(["value": value])
        } else if status == errSecItemNotFound {
            call.resolve(["value": NSNull()])
        } else {
            call.reject("Couldn't read the keychain (\(status)).")
        }
    }

    @objc func keychainSet(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), let value = call.getString("value") else { return call.reject("Missing name or value") }
        let query = keychainQuery(name)
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        status == errSecSuccess ? call.resolve() : call.reject("Couldn't save the key in the keychain (\(status)).")
    }

    @objc func keychainDelete(_ call: CAPPluginCall) {
        guard let name = call.getString("name") else { return call.reject("Missing name") }
        let status = SecItemDelete(keychainQuery(name) as CFDictionary)
        status == errSecSuccess || status == errSecItemNotFound ? call.resolve() : call.reject("Couldn't remove the key (\(status)).")
    }

    // MARK: Files

    // Only plain names (settings.json, sessions.json): the page can't reach outside this folder.
    private func fileURL(_ name: String) throws -> URL {
        guard !name.isEmpty, !name.contains("/"), !name.hasPrefix(".") else {
            throw NSError(domain: "KrackLoop", code: 1, userInfo: [NSLocalizedDescriptionKey: "Bad file name"])
        }
        let folder = try FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("KrackLoop", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(name)
    }

    @objc func fileRead(_ call: CAPPluginCall) {
        do {
            let url = try fileURL(call.getString("name") ?? "")
            guard FileManager.default.fileExists(atPath: url.path) else { return call.resolve(["text": NSNull()]) }
            call.resolve(["text": try String(contentsOf: url, encoding: .utf8)])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func fileWrite(_ call: CAPPluginCall) {
        do {
            let url = try fileURL(call.getString("name") ?? "")
            try Data((call.getString("text") ?? "").utf8).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            call.resolve()
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    // MARK: Streaming HTTP

    // All task bookkeeping happens on this one serial queue, which is also the session's delegate queue.
    private let httpQueue: OperationQueue = {
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        queue.name = "com.krackloop.http"
        return queue
    }()

    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.default
        // A full 45-minute review can take minutes to write.
        configuration.timeoutIntervalForRequest = 300
        configuration.timeoutIntervalForResource = 1800
        configuration.waitsForConnectivity = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: self, delegateQueue: httpQueue)
    }()

    private struct Pending {
        let task: URLSessionDataTask
        // Resolved once the response head arrives; nil after that.
        var call: CAPPluginCall?
    }

    private var pending: [Int: Pending] = [:]
    private var idsByTask: [Int: String] = [:]
    private var tasksById: [String: Int] = [:]

    // URLSession sets these itself.
    private static let reservedHeaders: Set<String> = ["content-length", "host", "connection", "accept-encoding"]

    @objc func httpRequest(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let urlString = call.getString("url"), let url = URL(string: urlString),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http"
        else { return call.reject("Bad request URL") }

        var request = URLRequest(url: url)
        request.httpMethod = call.getString("method") ?? "GET"
        for (name, value) in call.getObject("headers") ?? [:] {
            guard let value = value as? String, !Self.reservedHeaders.contains(name.lowercased()) else { continue }
            request.setValue(value, forHTTPHeaderField: name)
        }
        if let body = call.getString("body") {
            guard let data = Data(base64Encoded: body) else { return call.reject("Bad request body") }
            request.httpBody = data
        }

        httpQueue.addOperation {
            let task = self.session.dataTask(with: request)
            self.pending[task.taskIdentifier] = Pending(task: task, call: call)
            self.idsByTask[task.taskIdentifier] = id
            self.tasksById[id] = task.taskIdentifier
            task.resume()
        }
    }

    @objc func httpCancel(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        httpQueue.addOperation {
            if let taskId = self.tasksById[id] { self.pending[taskId]?.task.cancel() }
            call.resolve()
        }
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                           completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let taskId = dataTask.taskIdentifier
        guard let http = response as? HTTPURLResponse, let call = pending[taskId]?.call else {
            completionHandler(.cancel)
            return
        }
        var headers: [String: String] = [:]
        for (name, value) in http.allHeaderFields {
            guard let name = name as? String else { continue }
            // URLSession has already decoded the body, so these would no longer be true.
            if ["content-encoding", "content-length"].contains(name.lowercased()) { continue }
            headers[name] = "\(value)"
        }
        pending[taskId]?.call = nil
        call.resolve([
            "status": http.statusCode,
            "statusText": HTTPURLResponse.localizedString(forStatusCode: http.statusCode),
            "headers": headers,
        ])
        completionHandler(.allow)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let id = idsByTask[dataTask.taskIdentifier] else { return }
        notifyListeners("httpChunk", data: ["id": id, "data": data.base64EncodedString()])
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let taskId = task.taskIdentifier
        let id = idsByTask.removeValue(forKey: taskId)
        if let id { tasksById.removeValue(forKey: id) }
        let entry = pending.removeValue(forKey: taskId)
        if let call = entry?.call {
            // Failed before any response: the page sees a network error.
            call.reject(error?.localizedDescription ?? "No response")
        } else if let id {
            var end: [String: Any] = ["id": id]
            if let error { end["error"] = error.localizedDescription }
            notifyListeners("httpEnd", data: end)
        }
    }

    // MARK: Screen

    @objc func keepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }
}
