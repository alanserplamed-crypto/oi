# Arquitetura

```
 App responsáveis (Flutter: Android/iOS)          Supervisionados
        │ HTTPS REST + WSS (JWT 15 min)         ┌─ Android (Kotlin): FGS + Acessibilidade + UsageStats
        ▼                                       ├─ Windows (.NET): Serviço SYSTEM ⇄ pipe ⇄ Agente bandeja
 ┌──────────────────────────┐  HTTPS + WSS      └─ iOS (Swift): FamilyControls/ManagedSettings
 │ Backend (Fastify + ws)   │◀──────────────────── token de dispositivo opaco (32 bytes)
 │  - auth, famílias        │
 │  - vinculação por código │   regras (policy) versionadas → push via WS → aplicadas LOCALMENTE (offline)
 │  - hub tempo real        │   comandos → fila store-and-forward (entregues ao reconectar)
 │  - retenção / alertas    │   telemetria agregada (uso diário por app, status, localização opcional)
 └───────────┬──────────────┘
             ▼ PostgreSQL 16
```

## Laboratório (fase atual)
- **Painéis web**: SPA em JS puro servida pelo próprio backend em `/`, sem etapa de build.
  - `backend/web/js/admin.js`: console administrativo.
  - `family.js`, `device.js`, `rules.js` e `files.js`: painel familiar.
  - `media.js`: visualizador WebRTC e diagnóstico.
  - Admins usam o **mesmo** painel familiar quando abrem uma família por grant.
- **Mídia ao vivo**: WebRTC.
  - O navegador faz a oferta (recvonly).
  - O Android responde com Camera2 / AudioRecord / MediaProjection usando `io.getstream:stream-webrtc-android`.
  - A sinalização passa pelo WebSocket existente (`signal`, `media_*`).
  - STUN público e TURN coturn auto-hospedado, com credenciais HMAC temporárias.
- **Arquivos**: upload em streaming (`application/octet-stream`), cifrado em disco (`FILES_DIR`) e indexado no Postgres.

## Decisões (e por quê)

| Decisão | Motivo |
|---|---|
| **Backend em Fastify + TypeScript** (não NestJS) | Menos boilerplate, rápido, fácil para IA; NestJS não traz benefício neste tamanho. |
| **PostgreSQL puro, SQL explícito** (não Supabase) | Sem lock-in, custo zero em VPS, controle total de autorização; Supabase RLS duplicaria a lógica. |
| **WebSocket próprio** (não Firebase RTDB) | Um canal bidirecional por dispositivo, comandos com ACK, presença online/offline. |
| **Regras aplicadas no dispositivo** | Funciona offline; servidor só distribui a política versionada. |
| **Flutter para o app dos responsáveis** | Um código para Android e iOS; o app não precisa de APIs de sistema especiais. |
| **Kotlin nativo no supervisionado Android** | Precisa de Serviço em primeiro plano, AccessibilityService, UsageStats — APIs nativas; APK de 1,4 MB. |
| **Swift nativo no supervisionado iOS** | FamilyControls/ManagedSettings/DeviceActivity só existem em Swift. |
| **.NET 10 no Windows, serviço + agente** | Serviço SYSTEM não pode ser encerrado por conta padrão; agente na sessão vê a janela em primeiro plano e mostra a UI visível. |
| **Mapas OpenStreetMap (flutter_map)** | Sem chave de API paga. |
| **WebRTC com libwebrtc da GetStream** | O Google não publica mais o artefato oficial do Android. O GetStream mantém builds atualizados com a API `org.webrtc`. |
| **Painéis em JS puro (sem React/build)** | Menos dependências e deploy trivial; suficiente para o laboratório. Substituível depois sem mudar a API. |
| **Sem FCM/APNs ainda** | Exige credenciais do contratante (Firebase/Apple). Hoje: WS + fila. Ver BACKLOG. |

## Fluxos principais
- **Vinculação:** responsável cria perfil → `POST /children/:id/pairing-codes` (8 caracteres Crockford, 40 bits, 10 min, uso único, só o hash é salvo) → dispositivo mostra termo de consentimento → `POST /v1/pair/claim` → recebe `deviceToken` (só o SHA-256 fica no banco) → responsável recebe evento `device_paired` em tempo real.
- **Comando:** `POST /devices/:id/commands` → se online, vai pelo WS (status `delivered` após ACK) → dispositivo executa e chama `/v1/device/commands/:id/result` → evento `command_result` ao responsável. Offline: fica `pending` e é entregue ao reconectar (expira em 24 h).
- **Regras:** `PUT /children/:id/policy` (validação zod, `baseVersion` contra edição concorrente) → versão+1 → push `policy` a todos os dispositivos da criança.
- **Pedido de tempo:** dispositivo cria alerta `time_request` → responsável aprova → backend adiciona `grant` na política → push.
- **Cercas:** avaliadas no servidor a cada localização recebida, com histerese pela precisão do GPS.

## Escala
Hoje é instância única (hub em memória). Para múltiplas instâncias: `LISTEN/NOTIFY` do Postgres ou Redis pub/sub no `Hub` — interface já isolada em `backend/src/hub.ts`.

## Implantação (testes)
`docker compose up` + TLS. Opções sem custo: **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:8080` gera URL https temporária) ou Caddy com domínio próprio. Ver `docs/testing-real-devices.md`.
