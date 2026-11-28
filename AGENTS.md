# Instruções para agentes de IA (Claude, ChatGPT, Codex…)

Leia nesta ordem: `PROJECT_STATUS.md` → `ARCHITECTURE.md` → `docs/protocol.md` → o componente que vai alterar.

## Regras permanentes (do contratante)
- Não simular funcionalidades, não inventar resultados de testes nem APIs. Registre limitações em `PROJECT_STATUS.md`.
- Uma funcionalidade só está "concluída" quando implementada, integrada e testada. Sem aparelho real: diga isso explicitamente.
- Proibido: captura clandestina, ativação oculta de câmera/microfone, interceptação de mensagens, keylogging, ocultar o app, contornar proteções do SO.
- Nada comercial por enquanto (pagamentos, planos, landing pages, marketing).
- Não expor credenciais; nunca commitar `.env`, keystores, tokens. Não contratar serviços pagos sem autorização.
- Segurança não é adiável: todo endpoint novo de responsável deve usar `scope()` (checa a família); todo dado novo precisa de retenção definida.

## Convenções
- Contrato de regras único: `backend/src/policy.ts` (zod). Ao mudar, atualize `Rules.kt` (Android), `Rules.cs` (Windows), `Agent.swift` (iOS) e regenere `docs/contract/policy-examples.json` — os testes de contrato do Android e do Windows leem esse arquivo.
- A mesma semântica do motor de regras existe em `PolicyEngine.kt` e `PolicyEngine.cs`; mudanças devem ir para os dois com testes.
- Backend: SQL explícito (pg), migrações em `backend/migrations/NNN_*.sql` (nunca edite uma já aplicada em produção).
- Antes de commitar: `npm test` (backend), `./gradlew :app:testDebugUnitTest :app:lintDebug` (Android), `flutter analyze`, `dotnet test PP.Core.Tests`.
- Atualize `PROJECT_STATUS.md` e `CHANGELOG.md` ao final de cada ciclo.

## Ambiente
- Android SDK: `ANDROID_HOME` com platform 36 / build-tools 36. `apps/child_android/local.properties` é local (gitignored).
- .NET 10 SDK; os projetos Windows compilam no Linux graças a `EnableWindowsTargeting`, mas só rodam no Windows.
- iOS só compila em macOS (CI `child-ios`, `parent-app-ios`).
