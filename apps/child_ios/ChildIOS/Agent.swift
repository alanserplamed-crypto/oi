import Foundation
import UIKit
import CoreLocation
import FamilyControls
import ManagedSettings

/// Supervision logic for iOS using only Apple's official Screen Time APIs:
/// - FamilyControls: authorization (.child requires the device to be a child in Family Sharing).
/// - ManagedSettings: shields apps/categories and filters web domains.
/// App identifiers on iOS are opaque per-device tokens, so the guardian selects apps ON this device (FamilyActivityPicker).
@MainActor
final class Agent: NSObject, ObservableObject, CLLocationManagerDelegate {
    static let shared = Agent()
    @Published var authorized = AuthorizationCenter.shared.authorizationStatus == .approved
    @Published var selection = FamilyActivitySelection()
    @Published var lastError: String?
    @Published var policyVersion = 0
    @Published var locked = false
    @Published var activeSchedule: String?
    private let shield = ManagedSettingsStore()
    private let location = CLLocationManager()
    private var rules: [String: Any] = [:]
    private var timer: Timer?

    override init() {
        super.init()
        location.delegate = self
        if let d = UserDefaults.standard.data(forKey: "selection"), let s = try? JSONDecoder().decode(FamilyActivitySelection.self, from: d) { selection = s }
        if let d = Store.policyJSON, let p = try? JSONSerialization.jsonObject(with: d) as? [String: Any] { apply(policy: p, save: false) }
    }

    private var api: Api? { Store.server.map { Api(server: $0, token: Store.token) } }

    func requestAuthorization() async {
        do {
            try await AuthorizationCenter.shared.requestAuthorization(for: .child)
            authorized = AuthorizationCenter.shared.authorizationStatus == .approved
        } catch { lastError = "Autorização do Tempo de Uso negada: \(error.localizedDescription)" }
        await reportStatus()
    }

    func saveSelection(_ s: FamilyActivitySelection) {
        selection = s
        UserDefaults.standard.set(try? JSONEncoder().encode(s), forKey: "selection")
        enforce()
    }

    /// Foreground loop (iOS suspends us in background; location updates and BGAppRefresh wake us occasionally).
    func start() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in Task { @MainActor in await self.sync() } }
        Task { await sync() }
    }

    func sync() async {
        guard let api else { return }
        do {
            let p = try await api.call("GET", "/v1/device/policy")
            apply(policy: p, save: true)
            await reportStatus()
        } catch let e as ApiError where e.status == 401 {
            revoked()
        } catch { lastError = error.localizedDescription }
    }

    private func apply(policy p: [String: Any], save: Bool) {
        if save { Store.policyJSON = try? JSONSerialization.data(withJSONObject: p) }
        policyVersion = p["version"] as? Int ?? 0
        rules = p["rules"] as? [String: Any] ?? [:]
        enforce()
        let loc = rules["location"] as? [String: Any]
        if loc?["enabled"] as? Bool == true { location.requestAlwaysAuthorization(); location.startMonitoringSignificantLocationChanges() }
        else { location.stopMonitoringSignificantLocationChanges() }
    }

    /// Applies shields. Schedules/locked shield everything; otherwise shield the apps selected on this device.
    func enforce() {
        guard authorized else { return }
        locked = rules["locked"] as? Bool == true
        activeSchedule = Self.activeSchedule(rules)
        if locked || activeSchedule != nil {
            shield.shield.applications = nil
            shield.shield.applicationCategories = .all()
            shield.shield.webDomainCategories = .all()
        } else {
            shield.shield.applications = selection.applicationTokens.isEmpty ? nil : selection.applicationTokens
            shield.shield.applicationCategories = selection.categoryTokens.isEmpty ? nil : .specific(selection.categoryTokens)
            shield.shield.webDomainCategories = nil
        }
        let domains = ((rules["web"] as? [String: Any])?["blockedDomains"] as? [String]) ?? []
        shield.webContent.blockedByFilter = domains.isEmpty ? .auto() : .specific(Set(domains.map { WebDomain(domain: $0) }))
        // TODO(ios): daily/app limits need a DeviceActivityMonitor extension (see BACKLOG.md).
    }

    static func activeSchedule(_ rules: [String: Any], now: Date = Date()) -> String? {
        let tz = TimeZone(identifier: rules["timezone"] as? String ?? "") ?? .current
        var cal = Calendar(identifier: .gregorian); cal.timeZone = tz
        let c = cal.dateComponents([.weekday, .hour, .minute], from: now)
        let minute = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        let dow = (c.weekday ?? 1) - 1 // 0 = Sunday
        let yesterday = (dow + 6) % 7
        func hm(_ s: String) -> Int { Int(s.prefix(2))! * 60 + Int(s.suffix(2))! }
        for s in rules["schedules"] as? [[String: Any]] ?? [] {
            guard s["enabled"] as? Bool ?? true, let days = s["days"] as? [Int], let st = s["start"] as? String, let en = s["end"] as? String else { continue }
            let a = hm(st), b = hm(en)
            let active = a < b ? days.contains(dow) && minute >= a && minute < b
                               : (days.contains(dow) && minute >= a) || (days.contains(yesterday) && minute < b)
            if active { return s["name"] as? String }
        }
        return nil
    }

    func reportStatus() async {
        guard let api else { return }
        UIDevice.current.isBatteryMonitoringEnabled = true
        let level = UIDevice.current.batteryLevel
        let state = UIDevice.current.batteryState
        var body: [String: Any] = [
            "permissions": ["familyControls": authorized, "location": [.authorizedAlways, .authorizedWhenInUse].contains(location.authorizationStatus),
                            "backgroundLocation": location.authorizationStatus == .authorizedAlways],
            "policyVersion": policyVersion, "appVersion": "0.1.0", "osVersion": "iOS \(UIDevice.current.systemVersion)",
        ]
        if level >= 0 { body["batteryLevel"] = Int(level * 100); body["charging"] = state == .charging || state == .full }
        _ = try? await api.call("POST", "/v1/device/status", body)
    }

    func sendAlert(_ type: String, _ payload: [String: Any]) async -> Bool {
        guard let api else { return false }
        return (try? await api.call("POST", "/v1/device/alerts", ["type": type, "payload": payload])) != nil
    }

    func sos() async -> Bool {
        var p: [String: Any] = [:]
        if let l = location.location { p = ["lat": l.coordinate.latitude, "lng": l.coordinate.longitude, "accuracy": l.horizontalAccuracy] }
        return await sendAlert("sos", p)
    }

    private func revoked() {
        shield.clearAllSettings()
        location.stopMonitoringSignificantLocationChanges()
        Store.clear()
        objectWillChange.send()
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let fixes = locations.suffix(20).map { ["lat": $0.coordinate.latitude, "lng": $0.coordinate.longitude, "accuracy": $0.horizontalAccuracy,
                                                "recordedAt": ISO8601DateFormatter().string(from: $0.timestamp)] as [String: Any] }
        Task { @MainActor in
            _ = try? await self.api?.call("POST", "/v1/device/locations", ["fixes": fixes])
            await self.reportStatus() // location wake-ups double as background heartbeats
        }
    }
}
