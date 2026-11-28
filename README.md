# parental-platform

Sistema de controle parental (nome provisório) — responsáveis gerenciam celulares Android/iOS e computadores Windows com uma única conta.
Concorrente funcional do FlashGet Kids, **sem** funcionalidades clandestinas (ver `FEATURE_MATRIX.md`).

| Componente | Pasta | Tecnologia | Estado |
|---|---|---|---|
| Backend central + **painéis web (admin e família)** | `backend/`, `backend/web/` | Node 22 + TypeScript, Fastify 5, PostgreSQL 16, WebSocket, WebRTC (sinalização), JS puro | 28 testes de integração + E2E Chromium |
| App dos responsáveis (Android + iOS) | `apps/parent_app/` | Flutter 3.50 | compila (APK), não testado em aparelho |
| Supervisionado Android | `apps/child_android/` | Kotlin nativo + OkHttp + libwebrtc | compila (APK), 6 testes JVM; sessões ao vivo e arquivos ainda sem teste em aparelho |
| Supervisionado Windows | `apps/child_windows/` | .NET 10: serviço SYSTEM + agente de bandeja WinForms | compila, 8 testes do Core |
| Supervisionado iOS | `apps/child_ios/` | Swift/SwiftUI, FamilyControls + ManagedSettings | código pronto, compilação só no CI macOS |

**Fase atual: laboratório** (backend + painéis web + APK Android). **Comece por:** `PROJECT_STATUS.md` (o que funciona, o que falta testar) e `docs/testing-real-devices.md` (como instalar nos aparelhos).

## Ver o painel agora (seu PC + HTTPS grátis)
Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\lab-up.ps1` · Linux/macOS: `./scripts/lab-up.sh`. O script mostra a URL https e o login do admin. Detalhes em `docs/testing-real-devices.md`.

## Rodar o backend localmente

```bash
cp .env.example .env   # defina POSTGRES_PASSWORD e JWT_SECRET (openssl rand -base64 48)
docker compose up -d --build
curl http://localhost:8080/health
```

Sem Docker: `cd backend && npm ci && DATABASE_URL=... JWT_SECRET=... npm run dev`.

## Testes

```bash
cd backend && npm test                                   # precisa de Postgres (TEST_DATABASE_URL)
cd apps/child_android && ./gradlew :app:testDebugUnitTest :app:assembleDebug
cd apps/parent_app && flutter analyze && flutter build apk
cd apps/child_windows && dotnet test PP.Core.Tests && dotnet build ParentalPlatform.Windows.slnx
```

O CI (`.github/workflows/ci.yml`) roda tudo isso e publica os instaláveis como *artifacts* (APKs e pacote Windows).

## Documentos
`ARCHITECTURE.md` · `FEATURE_MATRIX.md` · `SECURITY.md` · `BACKLOG.md` · `PROJECT_STATUS.md` · `CHANGELOG.md` · `docs/protocol.md` · `docs/research/flashget-kids.md` · `AGENTS.md`/`CLAUDE.md` (regras para agentes de IA)
