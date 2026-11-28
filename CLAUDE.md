# CLAUDE.md

Siga `AGENTS.md` (regras do projeto, convenções e ambiente) — vale para o Claude também.
Resumo do que mais importa:
- Leia `PROJECT_STATUS.md` antes de começar e atualize-o ao terminar.
- Nunca declare algo testado sem ter rodado o teste; testes em aparelho real ficam como pendentes com instruções.
- Contrato de regras: `backend/src/policy.ts` → espelhos em Kotlin/C#/Swift + `docs/contract/policy-examples.json`.
- Comandos: `cd backend && npm test` · `cd apps/child_android && ./gradlew :app:testDebugUnitTest :app:assembleDebug` · `cd apps/parent_app && flutter analyze` · `cd apps/child_windows && dotnet test PP.Core.Tests`.
