# Estabilidade das transmissões ao vivo (câmera, microfone, tela) — v0.3.0

Este documento registra o que foi implementado, a viabilidade de cada requisito por versão do Android, o que foi testado e como, e as limitações reais encontradas. **Nada aqui foi executado num aparelho Android**: o ambiente de desenvolvimento não tem KVM nem aparelho conectado. O roteiro para o aparelho está em `docs/testing-real-devices.md` (itens E1–E17).

## Como funciona agora
```
Painel (navegador, faz a offer) ──WS──▶ Servidor ──WS──▶ Celular (MediaService, responde)
        ◀──────────── mídia WebRTC P2P ou via TURN ────────────▶
```
- **Estados no servidor:** `requested → accepted → active ⇄ interrupted → ended | failed` (e `declined`, `expired`).
  - `active` só quando o celular informa que a mídia está fluindo (`media_state: live`).
  - `interrupted` acumula causas independentes: canal do celular caiu, canal do responsável caiu, mídia/captura com problema.
  - A sessão volta a `active` quando todas as causas somem. Se isso não acontecer em `MEDIA_RECONNECT_GRACE_SECONDS` (padrão 60 s), ela é encerrada com o motivo da primeira causa.
- **Reconexão (navegador):**
  - conexão de mídia `disconnected` por 4 s → reinício de ICE;
  - se o reinício não resolve em 8 s, ou a conexão chega a `failed` → nova `RTCPeerConnection` com nova geração (`gen`), com espera de 1 s, 2 s, 4 s e 8 s;
  - o canal de tempo real reconectar, o celular voltar ou o painel ser recarregado também levam a uma nova conexão.
- **Celular:** a captura (a parte protegida pelo consentimento) roda uma única vez. Quando chega uma offer de `gen` novo, só a PeerConnection é descartada e recriada. O `SessionSupervisor` (Kotlin puro, testado na JVM) decide o que informar e quando desistir:
  - primeira conexão: 45 s;
  - reconexão: tolerância + 5 s;
  - sinalização: tolerância + 15 s;
  - captura: igual à tolerância.
  - Queda de até 3 s não é informada, para não oscilar.
- **Registro:** cada sessão tem uma linha do tempo em `media_session_events` (requested, accepted, live, interrupted, interruption_cause, resumed, device_resumed, ended, post_mortem). A sessão guarda `live_at`, `interruptions`, `interrupted_ms`, `end_category` e `live_state`. Os eventos são apagados junto com a sessão (retenção de 90 dias).
- **Motivos e categorias:** `backend/src/mediaReasons.ts` é a fonte única. Categorias:
  - `voluntary`: uma pessoa decidiu;
  - `network`: falha de conexão;
  - `system`: o Android parou a captura ou o app;
  - `policy`: regra da plataforma;
  - `error`: falha inesperada.

## Viabilidade por requisito e versão do Android
Legenda: ✅ implementado e testado em navegador/servidor/JVM · 🔧 implementado, **falta testar em aparelho** · ⚠ parcial / limitação do Android · ❌ inviável

| Requisito | 8.0–9 (API 26–28) | 10 (29) | 11–13 (30–33) | 14 (34) | 15–16 (35–36) | Observações |
|---|---|---|---|---|---|---|
| Continuar com o app minimizado ou trocando de app | 🔧 | 🔧 | 🔧 | 🔧 | 🔧 | Serviço em primeiro plano tipado (camera/microphone/mediaProjection), independente das Activities. Do 11 em diante o acesso à câmera e ao microfone em segundo plano exige que o serviço tenha sido iniciado com o app em primeiro plano. Isso já acontece, porque ele inicia a partir da tela de aceite |
| Continuar ao fechar a interface (arrastar dos recentes) | ⚠ | ⚠ | ⚠ | ⚠ | ⚠ | `stopWithTask=false` + `onTaskRemoved` mantém o serviço no Android puro. **Xiaomi/MIUI, Huawei, alguns Samsung e outros matam o processo mesmo assim**: o app não consegue impedir. O fim é registrado como "O Android encerrou o app" quando o app volta (do 11 em diante, com a causa exata) |
| Evitar encerramentos acidentais | 🔧 | 🔧 | 🔧 | 🔧 | 🔧 | Queda de rede não encerra mais na hora. O botão ENCERRAR continua com **um toque**: é a garantia de privacidade de quem está com o celular, por isso não pedimos confirmação. Do 14 em diante a notificação pode ser dispensada pelo usuário; nesse caso ela é reposta (`deleteIntent`) |
| Reconexão automática em falhas temporárias | ✅ painel/servidor · 🔧 celular | = | = | = | = | O app pede reinício de ICE ao trocar de rede (`registerDefaultNetworkCallback`, API 24+) e reconecta o WebSocket. Sem TURN, a reconexão entre redes diferentes (4G ↔ Wi-Fi de outra casa) costuma falhar, como a primeira conexão |
| Manter a sessão com a tela desligada | ⚠ | ⚠ | ⚠ | ⚠ | ⚠ | Wake lock parcial + Wi-Fi lock (low-latency do 10 em diante, high-perf antes). O **Doze** (celular parado, tela apagada, fora da tomada) pode cortar a rede se o app não estiver na lista "sem otimização de bateria". O app já pede essa isenção. Não verificado em aparelho |
| Responsável encerra pelo painel | ✅ | = | = | = | = | Qualquer responsável com escopo `media` pode encerrar, até a sessão pedida por outro. Se o celular estiver offline, ele recebe o fim ao reconectar (`media_resume` → `media_end`) e, no pior caso, encerra sozinho quando a sinalização some por mais que a tolerância + 15 s |
| Aviso imediato com o motivo | ✅ com o painel aberto | = | = | = | = | Aviso na hora em qualquer página do painel, mais o alerta persistente `media_stopped`. **Sem push** (FCM não configurado): quem não estiver com o painel aberto só vê o alerta depois |
| Distinguir voluntária / conexão / sistema | ✅ servidor · 🔧 celular | ⚠ | ✅/🔧 | ✅/🔧 | ✅/🔧 | Ver limitações abaixo: causa da morte do processo só do 11 em diante (`ApplicationExitInfo`); "Parar compartilhamento" na interface do sistema e a parada da projeção pelo próprio Android chegam pelo mesmo callback |
| Estado real no painel | ✅ | = | = | = | = | Mostra três fontes: o servidor, o que o celular informa (conectando/transmitindo/reconectando/captura pausada) e o estado da conexão de mídia no próprio navegador |
| Registrar início, duração, interrupções e fim | ✅ | = | = | = | = | Linha do tempo + contadores. Duração = aceite → fim; tempo interrompido somado no servidor |
| Revogação de consentimento | 🔧 | 🔧 | 🔧 | 🔧 | 🔧 | ENCERRAR no celular, desvincular, revogar o acesso de admin → fim imediato. Revogar a permissão nas configurações faz o **Android matar o app**: do 11 em diante vira "Permissão revogada"; antes disso, "O Android encerrou o app" |
| Indicadores obrigatórios | 🔧 | 🔧 | 🔧 | 🔧 | 🔧 | Notificação obrigatória. Se as notificações do app ou do canal forem desativadas, a sessão termina (`indicator_hidden`). Do 13 em diante, a sessão não começa sem `POST_NOTIFICATIONS`. O ponto verde de câmera/microfone (12+) e o aviso de projeção são do sistema e não podem ser escondidos |
| Não reiniciar sessão encerrada voluntariamente | ✅ | = | = | = | = | `START_NOT_STICKY`; o supervisor é final depois de `end`; o servidor recusa `media_resume` de sessão terminada. Testado (S6/S7 e testes de integração) |
| Retomar após o Android matar o app | ❌ | ❌ | ❌ | ❌ | ❌ | **Inviável por decisão e pelo SO**: exigiria novo consentimento. Do 14 em diante o Android proíbe iniciar serviço de câmera/microfone a partir do segundo plano, e o token de MediaProjection é de uso único. A sessão termina com o motivo |
| Câmera tomada por outro app | 🔧 | 🔧 | 🔧 | 🔧 | 🔧 | "Captura pausada"; o app tenta reabrir quando a câmera volta (`AvailabilityCallback` + nova tentativa a cada 5 s). Se ela não voltar dentro da tolerância, o fim é "Câmera indisponível" |
| Tela: compartilhar um único app | — | — | — | ⚠ 14 QPR2+ | 🔧 | `onCapturedContentVisibilityChanged` informa quando o app compartilhado fica oculto (tela preta); o painel mostra isso. Não encerra a sessão |

## Limitações reais encontradas
1. **Atalhos de privacidade de câmera e microfone (12+):** o SDK público (até a API 36) só tem `supportsSensorToggle()`; não existe forma de ler se o atalho está **ligado**. A câmera bloqueada aparece como erro/desconexão de câmera: "captura pausada" e, depois da tolerância, "Câmera indisponível". O microfone bloqueado só entrega silêncio: o app não detecta.
2. **"Parar compartilhamento" na interface do sistema e a parada da projeção pelo Android** chegam pelo mesmo `MediaProjection.Callback.onStop()`. Os dois são registrados como `screen_projection_stopped_by_system` (categoria sistema). Não dá para saber se foi a pessoa.
3. **Causa da morte do processo** só do Android 11 em diante (`getHistoricalProcessExitReasons`). No 8–10 o fim aparece como `process_killed:unknown`.
4. **Fabricantes que matam o app ao arrastá-lo dos recentes:** não há como impedir pelo app. Só a configuração de bateria do aparelho ("Sem restrição" / "Início automático") ajuda.
5. **Sem TURN, a reconexão entre redes diferentes provavelmente falha** (o mesmo vale para a primeira conexão). O Cloudflare Tunnel não transporta TURN.
6. **Detecção de queda leva tempo:** nos testes, o Chromium só marca a conexão de mídia como `disconnected` de 5,7 a 7,7 s depois do corte, e como `failed` cerca de 30 s depois. Quedas de até ~8 s se resolvem sozinhas, sem o servidor registrar interrupção (o painel mostra "sem imagem — reconectando" enquanto isso). A libwebrtc do Android tem temporizadores parecidos, mas isso não foi medido.
7. **Sem push:** o aviso imediato depende do painel aberto. O alerta fica salvo.
8. **Um único processo de servidor:** temporizadores e causas de interrupção ficam em memória. Se o servidor reiniciar, as sessões vivas são encerradas como `server_restarted` (categoria erro), sem retomada.
9. **APK antigo (0.2.x)** não envia `media_state`: com ele, a sessão fica em `accepted` no painel, mesmo transmitindo.

## O que foi testado, e como
| Teste | O que cobre | O que **não** cobre |
|---|---|---|
| `backend/test/media-stability.test.ts` (8 testes) | Interrupção/retomada pela queda do canal do celular e do responsável, `media_state`, tolerância esgotada, post-mortem, classificação, desvincular, reinício do servidor, encerramento remoto, recusa de retomada após o fim, linha do tempo | Mídia real |
| `SessionSupervisorTest` (9 testes JVM) | Debounce, prazos (primeira conexão, reconexão sem reinício por oscilação, sinalização, captura), final após `end`, mapeamento de `ApplicationExitInfo` | Código Android (câmera, projeção, serviço) |
| `backend/e2e/stability-test.mjs` | Painel real + servidor real + WebRTC real no Chromium; cortes de rede reais com iptables; WebSocket derrubado; recarregar a página; encerramentos | O "celular" é um peer de **protocolo** no Chromium: **o `MediaService.kt` não roda** |
| `./gradlew :app:lintDebug :app:assembleDebug` | O APK compila e o lint não acusa erro | Execução |

Resultados na seção abaixo.

## Resultados (`stability-test.mjs`, 2026-11-29, 3 execuções seguidas com o código final)
Ambiente: container Linux, Chromium do Playwright (câmera sintética 640×480), servidor local com `MEDIA_RECONNECT_GRACE_SECONDS=45`, sem TURN (rota `host/udp`). **18/18 cenários passaram nas 3 execuções**, sem erro de console no painel.

| Cenário | Medido (execução 1 / 2 / 3) |
|---|---|
| S1 início da sessão até o vídeo tocar | 178 / 194 / 191 ms |
| S2 corte de 2 s na rede de mídia (3× por execução) | vídeo volta 253–262 ms após o corte acabar; nenhuma interrupção registrada (abaixo do debounce) |
| S3.1–S3.2 corte de 8 s | painel mostra "sem imagem" após 6,1–6,7 s; vídeo volta 1,26 s após a rede voltar; servidor não registra interrupção (o celular ainda não tinha passado do debounce) |
| S3.3 corte de 15 s | painel "sem imagem" após 6,5–6,7 s; servidor em `interrupted` ~3 s depois; reinício de ICE; vídeo volta 0,5 s após a rede voltar |
| S3.4 corte de 35 s (ICE chega a `failed`) | reinício de ICE sem sucesso → **nova PeerConnection** (novo `gen`); vídeo volta 0,5–1,3 s após a rede voltar; sessão continua `active` |
| S4 WebSocket do celular derrubado por 5 s | vídeo P2P continua (~100 quadros durante a queda); `interrupted` → `device_resumed` → `active` |
| S5 painel recarregado (5× por execução) | reanexa e o vídeo volta em 520–535 ms |
| S6 "Encerrar sessão" no painel | celular recebe `ended_by_viewer`; categoria voluntária; nenhuma nova offer nos 4 s seguintes |
| S7 ENCERRAR no celular | aviso "Encerrada no celular (botão ENCERRAR) · voluntária"; nada recomeça |
| S8 celular some (sem voltar) | `interrupted` em ~0,2 s; `failed` / "Celular desconectou do servidor" / falha de conexão em 44,9 s; 1 alerta `media_stopped` |
| S9 rede de mídia fora por tempo indefinido | `failed` / `reconnect_timeout:peer_disconnected` em 53,7 s (≈ 6–8 s para detectar + 45 s de tolerância) |

Antes de chegar a esse resultado, o teste encontrou os bugs listados no `PROJECT_STATUS.md`, todos corrigidos. Um deles (offer perdida ao reanexar) aparecia em 1 de cada ~3 execuções; por isso o S5 agora roda 5 vezes por execução.

**Estes números não valem para o Android.** O peer do teste roda no Chromium; os temporizadores da libwebrtc do Android, a captura real, o consumo de bateria e o comportamento de cada fabricante só podem ser medidos com o roteiro E1–E17 em aparelho.
