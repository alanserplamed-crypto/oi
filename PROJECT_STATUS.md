# PROJECT_STATUS — atualizado em 2026-11-28 (ciclo 1)

## Resumo
A fundação e a primeira versão de todos os componentes estão escritas.
- **Backend**: testado de ponta a ponta com testes automatizados contra Postgres, HTTP e WebSocket reais.
- **Apps**: compilam. **Nenhum foi executado em aparelho real**, porque o ambiente de desenvolvimento não tem emulador (sem KVM) nem dispositivo. O próximo passo crítico é o roteiro de `docs/testing-real-devices.md`.

## O que está funcionando (verificado)
| Item | Como foi verificado |
|---|---|
| Cadastro, login, refresh rotativo com detecção de reutilização, logout | `backend/test/flow.test.ts` (17 testes, todos passando) |
| Vinculação por código de uso único, evento em tempo real ao responsável | idem |
| WebSocket: presença online/offline, comandos com resultado, fila offline entregue ao reconectar | idem |
| Regras: validação, versão, controle de concorrência, push ao dispositivo | idem |
| Uso diário agregado, localização, cerca (entrada), SOS, pedido de tempo com aprovação e grant | idem |
| Alerta de permissão perdida, revogação de dispositivo (WS 4001 + token inválido), isolamento entre famílias, auditoria | idem |
| Servidor real sobe, aplica migração, `/health`, headers de segurança, rate limit | execução manual de `src/index.ts` |
| Motor de regras Android (bloqueio, horário atravessando meia-noite, limites, grants) e contrato JSON com o backend | 6 testes JVM (`./gradlew :app:testDebugUnitTest`) |
| APK Android supervisionado compila; lint sem erros | `assembleDebug`, `lintDebug` |
| APK do app dos responsáveis compila; `flutter analyze` sem erros/avisos | `flutter build apk --release` (54 MB) |
| Motor de regras Windows, contrato JSON, edição segura do arquivo hosts (incl. anti-injeção) | 8 testes xUnit (`dotnet test PP.Core.Tests`) |
| Serviço e agente Windows compilam e publicam (single-file win-x64) | `dotnet build` / `dotnet publish` no Linux |

## Parcialmente implementado
- **App iOS supervisionado** (`apps/child_ios`):
  - Pronto: código de vinculação, status, shields via ManagedSettings, filtro de domínios, localização por mudanças significativas e SOS.
  - Ainda não compilado: só compila no macOS (job `child-ios` do CI).
  - Falta: limites diários (extensão DeviceActivity) e comandos remotos, que dependem de APNs.
- **App dos responsáveis no iOS**: o mesmo código Flutter; o job `parent-app-ios` do CI compila sem assinatura.
- **Filtro web**:
  - Windows: implementado via arquivo hosts.
  - iOS: via ManagedSettings.
  - Android: ainda não (planejado com VpnService).
- **Alerta de desconexão**: o job existe (a cada 1 min, com limite de 30 min), mas não tem teste automatizado.
- **Push (FCM/APNs)**: não implementado; precisa das credenciais do contratante. Hoje tudo passa por WebSocket e pela fila offline.

## O que ainda precisa ser testado (em aparelho real)
1. **Android**:
   - Vinculação real e permissões no Android 13/14/15/16.
   - Estabilidade do serviço em primeiro plano em Xiaomi, Samsung e Motorola.
   - Bloqueio via Acessibilidade e localização em segundo plano.
   - Consumo de bateria.
2. **App dos responsáveis**: todas as telas em aparelho; mapa OSM.
3. **Windows**:
   - Instalação pelo `install.ps1`, lançamento do agente na sessão do usuário via `CreateProcessAsUser`.
   - Encerramento de processos, tela de pausa, arquivo hosts com SafeSearch, comportamento com várias contas.
4. **iOS**: tudo (requer conta Apple Developer e entitlement Family Controls).

## Problemas encontrados e corrigidos neste ciclo
- **Revogação da cadeia de sessões desfeita**: na detecção de reutilização de refresh token, a revogação era desfeita pelo ROLLBACK porque o erro era lançado dentro da transação. Corrigido e coberto por teste.
- **Lint Android**:
  - `getApplicationInfo(…, ApplicationInfoFlags)` exigia API 33.
  - `onBackPressed` deixa de ser chamado no targetSdk 36; agora usa `OnBackInvokedDispatcher`.

## Limitações conhecidas (não escondidas)
- **Android**:
  - A criança pode desativar permissões ou desinstalar. O responsável é alertado, mas não há bloqueio (sem Device Owner).
  - O APK de teste é debug: aceita http e é assinado com chave de debug.
- **Windows**:
  - Exige conta padrão para a criança.
  - O filtro por hosts não cobre navegadores com DNS-over-HTTPS.
  - A localização não é suportada.
- **iOS**:
  - Os apps a bloquear são escolhidos **no iPhone** (tokens opacos da Apple). O responsável não consegue escolher pelo app dele.
  - Sem canal em segundo plano contínuo.
- **Backend**: instância única; sem e-mail (recuperação de senha e verificação).
- **App dos responsáveis**:
  - A lista de "apps para bloquear" vem do uso de hoje, ou o ID é digitado.
  - Os textos estão só em PT-BR.

## Próximas tarefas
1. **Você**: executar o roteiro de teste em 2 celulares e me enviar os resultados e logs (`adb logcat -s PPAgent`).
2. Rodar o CI no GitHub e corrigir o que falhar nos jobs macOS e Windows (que não rodam aqui).
3. Filtro web no Android (VpnService DNS).
4. FCM: preciso que você crie um projeto Firebase (gratuito) e me passe o `google-services.json` com segurança.
5. Lista de apps instalados no Android e limites no iOS (DeviceActivity).

## Como continuar o desenvolvimento
- Leia `AGENTS.md` (regras e convenções) e `docs/protocol.md`.
- Ambiente usado neste ciclo:
  - Node 22, PostgreSQL 16 local (usuário `pp`, banco `parental_platform_test`).
  - Android SDK em `/opt/android-sdk`.
  - Flutter 3.50.1 em `/opt/flutter`.
  - .NET 10 em `/opt/dotnet`.
- Hosts liberados no ambiente: `dl.google.com`, `builds.dotnet.microsoft.com` e outros.
- Para testar o backend: `cd backend && TEST_DATABASE_URL=postgres://... npm test`.
