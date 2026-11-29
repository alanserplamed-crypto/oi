# PROJECT_STATUS — atualizado em 2026-11-29 (ciclo 4: estabilidade das transmissões)

## Prioridade atual
Laboratório funcional para testes em dispositivos próprios ou autorizados: **backend, painel administrativo, painel familiar e APK Android**, com várias famílias ao mesmo tempo. Windows, iOS e o app Flutter dos responsáveis ficam pausados. O código continua no repositório, mas não é prioridade.

Legenda: **✅ testado** (teste automatizado ou execução real descrita) · **🔧 implementado, falta testar em aparelho** · **❌ não implementado**

## Backend + banco
| Item | Estado | Evidência |
|---|---|---|
| Auth, sessões, refresh rotativo, contas desativadas | ✅ | `test/flow.test.ts`, `test/lab.test.ts` |
| Superadmin (bootstrap por env), admins com permissões configuráveis | ✅ | lab.test |
| Famílias de teste e contas de responsáveis criadas pelo admin | ✅ | lab.test + E2E no navegador |
| Grant administrativo temporário com escopos, auditado (`via_grant`), visível e revogável pela família | ✅ | lab.test + E2E |
| Isolamento entre famílias: dispositivos, arquivos, sessões, logs, sinalização WebRTC | ✅ | lab.test |
| Sinalização WebRTC (pedido → aceite → SDP/ICE → stats → fim), recusa, desconexão, ocupado, offline | ✅ | lab.test |
| TURN com credencial HMAC temporária (coturn) | ✅ geração testada · ❌ coturn não executado aqui |
| Arquivos: upload em streaming, AES-256-GCM em repouso (verificado no disco), busca/categoria, revogação, log de acesso, HTML nunca inline | ✅ | lab.test |
| Logs técnicos dos dispositivos (família e admin) | ✅ | lab.test |
| Imagem Docker | ✅ build validado no CI (run #4) | localmente o `npm ci` no docker falha pelo proxy do ambiente |

**Total do backend: 36 testes de integração passando** (8 de estabilidade de sessão, em `test/media-stability.test.ts`).

## Painéis web (`backend/web`)
| Item | Estado | Evidência |
|---|---|---|
| Login, console admin (todas as abas), criação de família, abrir família por grant com aviso visível | ✅ | `backend/e2e/ui-test.mjs` no Chromium real, 3 execuções seguidas sem erro de console |
| Painel familiar: perfis, vinculação com QR e contagem, evento "vinculado" em tempo real | ✅ | idem |
| Laboratório do dispositivo: teste de ping com latência medida (12–15 ms local) | ✅ | idem |
| Regras (editor JSON + atalhos), arquivos (miniaturas, lista, busca, visualizador, log) | ✅ telas carregam e regras salvam · arquivos com dados reais 🔧 |
| Visualizador WebRTC + diagnóstico (latência estimada, RTT, FPS, resolução, kbps, MB, perdas, quadros descartados, congelamentos, rota ICE, codec, tempo até o 1º quadro, desconexões) | ✅ contra peer WebRTC real (Chromium, câmera sintética): 640×480, 20 fps, VP8, 532 kbps, 1º quadro em 122 ms, encerramento propagado, stats gravadas | `backend/e2e/rtc-test.mjs` |
| Outros testes (self_test, locate, ring, mensagem, logs, pausa) | 🔧 | dependem do aparelho |

Bugs reais encontrados e corrigidos pelos testes no navegador:
1. `mount()` não achatava arrays.
2. Re-render atrasado sobrescrevia a página do dispositivo.
3. Resultado de comando chegava antes da resposta do POST.
4. Confirmação "vinculado" apagada por re-render.
5. Autoplay com som bloqueado pelo navegador.
6. `ontrack` por faixa recriava o `<video>` e ele ficava só com o áudio. Isso também afetaria o Android.

## APK Android (`apps/child_android`, v0.2.0)
| Item | Estado |
|---|---|
| Compila (`assembleDebug`, ≈45 MB com libwebrtc), lint sem erros, 6 testes JVM | ✅ |
| Vinculação com consentimento, serviço visível, status, uso, localização, bloqueios e horários offline, SOS, pedidos de tempo | 🔧 (ciclo 1) |
| Sessão ao vivo: `MediaConsentActivity` (aceite obrigatório) → `MediaService` (FGS camera/microphone/mediaProjection, notificação "ENCERRAR") → WebRTC (Camera2 / áudio / ScreenCapturerAndroid) → stats do encoder + bateria | 🔧 **nunca executado em aparelho** |
| Arquivos: Photo Picker / SAF / menu Compartilhar, categorias, nota, lista "meus arquivos", parar de compartilhar, pedido de arquivo por notificação | 🔧 |
| Logs técnicos (buffer, upload automático de warn/error, comando `upload_logs`), autodiagnóstico `self_test` | 🔧 |

## Troca de câmera frontal/traseira (ciclo 3)
| Item | Estado | Evidência |
|---|---|---|
| Controle `switch_camera` (alternar ou escolher frontal/traseira) pelo canal de sinalização autorizado da sessão | ✅ relay testado | `test/lab.test.ts` (28 testes) |
| Painel: botões "Alternar frente/verso", "Frontal", "Traseira" e indicador da câmera ativa | ✅ | `e2e/rtc-test.mjs`: traseira → frontal → traseira, sem erro de console. O peer de teste só **responde ao protocolo**, porque a câmera sintética do Chromium não troca de lente |
| Android: `CameraVideoCapturer.switchCamera` sem renegociar, câmera ativa na notificação ("Transmitindo a câmera FRONTAL/TRASEIRA") e nas métricas do dispositivo | 🔧 compila, lint sem erros, **falta testar em aparelho** | — |

## Estabilidade das transmissões (ciclo 4, v0.3.0) — detalhes em `docs/media-stability.md`
| Item | Estado | Evidência |
|---|---|---|
| Servidor: estado `interrupted` com tolerância (`MEDIA_RECONNECT_GRACE_SECONDS`), causas simultâneas, retomada, `media_resume`, post-mortem, categorias de motivo, linha do tempo, alerta `media_stopped`, fim ao desvincular, revogar o grant ou reiniciar o servidor, mensagens WS em ordem | ✅ | `test/media-stability.test.ts` |
| Painel: reconexão (reinício de ICE → nova PeerConnection por `gen`), reanexar após recarregar, estado real (servidor + celular + mídia local), encerramento remoto de qualquer sessão da família, aviso global, linha do tempo na tabela | ✅ contra peer de protocolo no Chromium, com cortes de rede reais (iptables) | `e2e/stability-test.mjs` — ver resultados em `docs/media-stability.md` |
| Android: `SessionSupervisor` (prazos, debounce, final após encerrar) | ✅ JVM | `SessionSupervisorTest` (9 testes) |
| Android: PeerConnection recriada sem parar a captura, wake/Wi-Fi lock, pedido de reinício de ICE ao trocar de rede, WebSocket reconectado na hora, retomada da câmera, notificação reposta, fim se as notificações forem desligadas, `POST_NOTIFICATIONS` obrigatória (13+), post-mortem via `ApplicationExitInfo` (11+), aviso de fim ao usuário | 🔧 compila, lint sem erros, **nunca executado em aparelho** | roteiro E1–E17 em `docs/testing-real-devices.md` |

Bugs reais achados pelos testes de estabilidade e corrigidos:
1. Mensagens WebSocket do mesmo socket processadas em paralelo, fora de ordem.
2. Aceite rápido perdido quando chegava antes da resposta do POST.
3. Estado desatualizado depois de recarregar o painel.
4. Offer perdida quando o painel reanexava antes de o WebSocket abrir. Aparecia em 1 de cada ~3 execuções.
5. `guard` e `toast` sem import (painel quebrado e aviso global ausente).

Limitações reais (resumo):
- os atalhos de privacidade de câmera e microfone não podem ser lidos pela API pública;
- "Parar compartilhamento" do sistema e a parada pelo Android chegam pelo mesmo callback;
- a causa da morte do processo só é conhecida do Android 11 em diante;
- fabricantes que matam o app ao arrastá-lo dos recentes não podem ser impedidos pelo app;
- não há retomada depois que o Android mata o app (exigiria novo consentimento; o Android 14+ proíbe);
- sem push, o aviso imediato depende do painel aberto.

## Limitações conhecidas
- **Sem emulador aqui** (sem KVM): nada do Android rodou ainda. Riscos principais no aparelho:
  - abrir a tela de aceite a partir do segundo plano (há notificação de fallback);
  - variações de câmera por fabricante;
  - consumo de bateria durante as sessões.
- **WebRTC fora da mesma rede precisa de TURN** com IP público. O Cloudflare Tunnel não serve para TURN.
- **Arquivos:**
  - download sem suporte a Range: o vídeo carrega inteiro antes de tocar;
  - limite de 50 MB por arquivo (configurável).
- **iOS e Windows:** sessões ao vivo e arquivos não implementados (ver FEATURE_MATRIX).
- **A sessão exige aceite do aparelho a cada vez**, por decisão de produto. Sem isso seria captura clandestina.

## CI (GitHub Actions, run #4, commit 691651a)
Todos os 6 jobs verdes: backend (testes + Docker), child-android (testes + lint + APK), parent-app (APK), parent-app-ios, child-ios (xcodebuild com pipefail — compila de verdade), child-windows (testes + publish).

## Próximas tarefas
1. **Você**: instalar o APK 0.3.0 e rodar o roteiro de `docs/testing-real-devices.md` (M1–M7 e **E1–E17**) em aparelhos de versões diferentes do Android (de preferência um 10 ou anterior, um 13 e um 14 ou mais novo, de fabricantes diferentes). Depois me passe a tabela, a "linha do tempo" das sessões e os logs técnicos.
2. Corrigir as falhas encontradas no aparelho, principalmente do `MediaService`.
3. Configurar um TURN com IP público para testar a reconexão entre redes diferentes.
4. Range requests para vídeo; miniaturas geradas no servidor.
5. Push FCM, para não depender do WebSocket aberto. Requer projeto Firebase (gratuito) seu.

## Como continuar
- Leia `AGENTS.md`, `docs/protocol.md` e `docs/testing-real-devices.md`.
- Ambiente deste ciclo:
  - Node 22 e PostgreSQL 16 locais;
  - Android SDK em `/opt/android-sdk`, Flutter em `/opt/flutter`, .NET 10 em `/opt/dotnet`;
  - Playwright/Chromium pré-instalados.
- Servidor de teste: veja `backend/e2e/README.md`.
