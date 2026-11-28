import SwiftUI
import FamilyControls

@main
struct ChildIOSApp: App {
    @StateObject private var agent = Agent.shared
    @State private var paired = Store.isPaired
    @State private var deepLinkCode: String?
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Group {
                if paired { StatusView(onRevoked: { paired = false }) } else { PairView(code: deepLinkCode ?? "", onPaired: { paired = true; agent.start() }) }
            }
            .environmentObject(agent)
            .onOpenURL { url in deepLinkCode = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value }
            .onChange(of: phase) { p in if p == .active && Store.isPaired { agent.start() } }
        }
    }
}

struct PairView: View {
    @State var server = "https://"
    @State var code: String
    @State var consent = false
    @State var status = ""
    var onPaired: () -> Void

    var body: some View {
        Form {
            Section("Vincular este iPhone") {
                TextField("Servidor", text: $server).keyboardType(.URL).textInputAutocapitalization(.never)
                TextField("Código de vinculação", text: $code).textInputAutocapitalization(.characters)
            }
            Section("O que acontece ao vincular") {
                Text("• Os responsáveis poderão bloquear apps e sites e definir horários, usando o Tempo de Uso da Apple.\n• Status (bateria, conexão) e — se ativado por eles — localização são compartilhados.\n• Não são coletados mensagens, fotos, senhas, câmera ou microfone.\n• A Apple exige que os responsáveis aprovem com o Compartilhamento Familiar.").font(.footnote)
                Toggle("Entendi e concordo", isOn: $consent)
            }
            Button("Vincular") { Task { await pair() } }.disabled(!consent || code.count < 6)
            if !status.isEmpty { Text(status).foregroundColor(.secondary) }
        }
    }

    func pair() async {
        status = "Vinculando…"
        do {
            let r = try await Api(server: server, token: nil).call("POST", "/v1/pair/claim", [
                "code": code, "platform": "ios", "name": UIDevice.current.name, "model": UIDevice.current.model,
                "osVersion": "iOS \(UIDevice.current.systemVersion)", "appVersion": "0.1.0"])
            Store.server = server; Store.token = r["deviceToken"] as? String; Store.childName = r["childName"] as? String
            if let p = r["policy"] { Store.policyJSON = try? JSONSerialization.data(withJSONObject: p) }
            onPaired()
        } catch { status = error.localizedDescription }
    }
}

struct StatusView: View {
    @EnvironmentObject var agent: Agent
    @State private var picking = false
    @State private var toast = ""
    var onRevoked: () -> Void

    var body: some View {
        NavigationView {
            List {
                Section { Text("Supervisionado: \(Store.childName ?? "-")"); Text("Regras v\(agent.policyVersion)") }
                if !agent.authorized { Button("Ativar Tempo de Uso (requer aprovação do responsável)") { Task { await agent.requestAuthorization() } } }
                if agent.locked { Text("⏸ Pausado pelos responsáveis") }
                if let s = agent.activeSchedule { Text("Horário ativo: \(s)") }
                Section("Apps bloqueados neste iPhone") {
                    Text("\(agent.selection.applicationTokens.count) apps, \(agent.selection.categoryTokens.count) categorias")
                    Button("Escolher apps (responsável)") { picking = true }.disabled(!agent.authorized)
                }
                Section {
                    Button("🆘 SOS") { Task { toast = await agent.sos() ? "SOS enviado" : "Falha ao enviar SOS" } }
                    Button("Pedir mais 30 minutos") { Task { toast = await agent.sendAlert("time_request", ["minutes": 30]) ? "Pedido enviado" : "Falha" } }
                }
                if !toast.isEmpty { Text(toast).foregroundColor(.secondary) }
                if let e = agent.lastError { Text(e).foregroundColor(.red).font(.footnote) }
            }
            .navigationTitle("parental-platform")
            .familyActivityPicker(isPresented: $picking, selection: Binding(get: { agent.selection }, set: { agent.saveSelection($0) }))
            .onReceive(agent.objectWillChange) { if !Store.isPaired { onRevoked() } }
        }
    }
}
