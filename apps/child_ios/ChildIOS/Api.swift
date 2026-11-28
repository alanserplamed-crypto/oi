import Foundation

struct ApiError: Error, LocalizedError {
    let status: Int; let code: String
    var errorDescription: String? { code == "invalid_or_expired_code" ? "Código inválido ou expirado" : "Erro \(status): \(code)" }
}

/// Minimal REST client. iOS App Transport Security enforces HTTPS.
struct Api {
    let server: String
    let token: String?

    func call(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> [String: Any] {
        guard let url = URL(string: server.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path) else { throw ApiError(status: 0, code: "bad_url") }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body { req.setValue("application/json", forHTTPHeaderField: "Content-Type"); req.httpBody = try JSONSerialization.data(withJSONObject: body) }
        let (data, res) = try await URLSession.shared.data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        let json = (data.isEmpty ? [:] : (try? JSONSerialization.jsonObject(with: data) as? [String: Any])) ?? [:]
        if status >= 400 { throw ApiError(status: status, code: json["error"] as? String ?? "error") }
        return json
    }
}
