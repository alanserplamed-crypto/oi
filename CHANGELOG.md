# Changelog

## 0.3.0 — 2026-11-29 (estabilidade das transmissões)
- Sessão ao vivo sobrevive a quedas temporárias: estado `interrupted` com tolerância configurável (`MEDIA_RECONNECT_GRACE_SECONDS`, padrão 60 s) para o celular sem servidor, o painel desconectado e a conexão de mídia caída.
- Reconexão WebRTC: reinício de ICE após 4 s desconectado; nova PeerConnection (geração `gen`) quando falha, com a captura continuando no celular. O celular pede reinício de ICE ao trocar de rede e reconecta o WebSocket na hora.
- Painel: estado real (servidor + celular + mídia no navegador), motivo e contagem regressiva da interrupção, duração, interrupções, reanexação após recarregar, encerramento remoto também de sessão pedida por outro responsável, aviso imediato em qualquer página e alerta persistente `media_stopped`.
- Motivos classificados em voluntária, conexão, sistema operacional, regra e erro (`backend/src/mediaReasons.ts`). Linha do tempo por sessão (`media_session_events`).
- Android: `SessionSupervisor` (testado na JVM), wake lock + Wi-Fi lock durante a sessão, retomada da captura da câmera quando ela volta, notificação obrigatória reposta se dispensada (Android 14+), encerramento se as notificações forem desativadas, `POST_NOTIFICATIONS` exigida no Android 13+, causa real do fim após o Android matar o app (`ApplicationExitInfo`, Android 11+), aviso ao usuário quando a sessão termina.
- Encerramentos automáticos: desvincular o dispositivo, revogar o acesso administrativo e reiniciar o servidor encerram as sessões afetadas com o motivo certo. Nada reinicia sozinho.
- Correções achadas pelos testes: mensagens WebSocket processadas fora de ordem; aceite rápido perdido antes da resposta do POST; estado desatualizado após recarregar; `guard`/`toast` não importados.

## 0.2.1 — 2026-11-28
- Sessão de câmera: troca entre câmera frontal e traseira durante a transmissão, sem reconectar. O painel tem botões "Alternar", "Frontal" e "Traseira" e mostra a câmera ativa. No Android, a notificação mostra qual lente está transmitindo.

## 0.2.0 — 2026-11-28 (laboratório)
- Funções `superadmin` e `admin`, com permissões configuráveis.
- Grants temporários, auditados e revogáveis pela família para o admin abrir painéis familiares.
- Painéis web servidos pelo backend:
  - console admin com famílias, contas, dispositivos, versões, logs, sessões, arquivos, acessos, auditoria e admins;
  - painel familiar com perfis, vinculação com QR, alertas, regras, arquivos, sessões, acessos e auditoria;
  - laboratório por dispositivo, com testes individuais e latência medida.
- Sessões WebRTC autorizadas de câmera, microfone e tela:
  - sinalização pelo WebSocket, TURN com credenciais temporárias e diagnóstico completo no painel;
  - no Android, aceite obrigatório na tela, serviço em primeiro plano visível e botão ENCERRAR.
- Arquivos compartilhados pelo seletor oficial do Android e pelo menu Compartilhar:
  - criptografados em repouso, com busca, categorias, visualizador, revogação e registro de acessos;
  - pedido de arquivo enviado ao dispositivo.
- Logs técnicos dos dispositivos, comando de autodiagnóstico e ticket de WebSocket para navegadores.
- Testes: 28 de integração no backend e E2E com Chromium (painel + WebRTC real).

## 0.1.0 — 2026-11-28
- Backend com autenticação (Argon2id, JWT + refresh rotativo), famílias, perfis e vinculação por código/QR de uso único.
- Canal WebSocket com presença, comandos com fila offline, regras versionadas com push, uso diário, localização, cercas com alertas, SOS, pedidos de tempo com aprovação, alerta de permissão perdida e de desconexão, auditoria e retenção.
- App Android supervisionado (Kotlin) com serviço em primeiro plano visível, termo de consentimento, Acessibilidade para aplicar bloqueios, horários e limites offline, UsageStats, localização, comandos (ping/locate/ring/message/lock) e SOS.
- App dos responsáveis (Flutter): login, perfis, vinculação com QR, painel em tempo real, dispositivo (comandos, mapa, uso), editor de regras e alertas.
- Agente Windows (.NET 10): serviço SYSTEM com encerramento de programas bloqueados, filtro de sites e SafeSearch via hosts, tela de pausa e vigia, mais agente de bandeja visível.
- App iOS supervisionado (Swift) usando FamilyControls/ManagedSettings, ainda não compilado localmente.
- CI do GitHub Actions gerando APKs e o pacote Windows.
- Pesquisa técnica do FlashGet Kids e matriz de funcionalidades.
