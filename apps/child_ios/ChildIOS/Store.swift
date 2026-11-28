import Foundation
import Security

/// Device credential in the Keychain (this device only, after first unlock); other state in UserDefaults.
enum Store {
    private static let service = "com.parentalplatform.child"
    static var server: String? {
        get { UserDefaults.standard.string(forKey: "server") }
        set { UserDefaults.standard.set(newValue, forKey: "server") }
    }
    static var childName: String? {
        get { UserDefaults.standard.string(forKey: "childName") }
        set { UserDefaults.standard.set(newValue, forKey: "childName") }
    }
    static var policyJSON: Data? {
        get { UserDefaults.standard.data(forKey: "policy") }
        set { UserDefaults.standard.set(newValue, forKey: "policy") }
    }
    static var token: String? {
        get {
            var out: CFTypeRef?
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: "deviceToken", kSecReturnData as String: true]
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return String(data: d, encoding: .utf8)
        }
        set {
            let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "deviceToken"]
            SecItemDelete(base as CFDictionary)
            guard let v = newValue else { return }
            var add = base
            add[kSecValueData as String] = Data(v.utf8)
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }
    static var isPaired: Bool { token != nil && server != nil }
    static func clear() { token = nil; server = nil; childName = nil; policyJSON = nil }
}
