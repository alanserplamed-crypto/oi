# Backlog (prioridade de cima para baixo)

## P0 — laboratório em aparelhos reais
- [ ] Executar o roteiro completo (A/F/T/M/AR/AD) de `docs/testing-real-devices.md` com 2 ou mais famílias.
- [ ] Medir no Android: bateria por minuto de sessão (câmera/mic/tela), dados por minuto em 640/960/1280 px, latência em Wi-Fi e em 4G com TURN.
- [ ] Subir coturn com IP público e validar a rota `relay`.
- [ ] Range requests para vídeo e miniaturas no servidor.
- [ ] Gravar o resultado de cada teste individual no backend (histórico por dispositivo), além da tela.

## P0 (anterior) — validar em aparelho
- [ ] Rodar o roteiro `docs/testing-real-devices.md` em 2 celulares Android reais e registrar os resultados em PROJECT_STATUS.
- [ ] Corrigir o que falhar (OEMs com otimização agressiva de bateria, Android 14/15/16).

## P1 — Android
- [ ] Filtro web: `VpnService` local que resolve DNS e bloqueia domínios, SafeSearch e categorias, sem MITM.
- [ ] Notificação push FCM para acordar o agente quando o WS cair (requer projeto Firebase do contratante).
- [ ] Lista de apps instalados enviada ao responsável, para escolher o que bloquear sem depender do uso de hoje.
- [ ] Device Admin para proteger a desinstalação, mantendo alerta e transparência.
- [ ] QR scanner no próprio app (hoje o QR abre o deep link pela câmera do sistema).
- [ ] Medir consumo de bateria em 24 h (Battery Historian) e ajustar intervalos.
- [ ] Release assinado (keystore do contratante) e preparação para o Play (declarações de Acessibilidade, QUERY_ALL_PACKAGES, FGS specialUse).

## P1 — Backend / app responsáveis
- [ ] Push FCM/APNs para alertas quando o app do responsável estiver fechado.
- [ ] Recuperação de senha e verificação de e-mail (requer provedor SMTP).
- [ ] Convidar um segundo responsável para a família (a tabela `family_members` já suporta).
- [ ] Gráfico semanal de uso; editar e excluir cercas no mapa.
- [ ] Migrar `package:flutter/material.dart` para `material_ui` (descontinuação anunciada no Flutter 3.47+).
- [ ] Escala horizontal do hub (LISTEN/NOTIFY).

## P2 — Windows
- [ ] Testar em Windows 10 e 11 reais (instalação, sessão padrão, reinício, várias contas).
- [ ] Filtro web robusto: WFP ou política de navegador (desativar DoH via GPO do Chrome/Edge/Firefox) + categorias.
- [ ] Assinatura de código (Authenticode) e instalador MSI.
- [ ] Senha do responsável para desinstalar.

## P2 — iOS
- [ ] Extensão `DeviceActivityMonitor` para limites diários e por app.
- [ ] `denyAppRemoval` via ManagedSettings.
- [ ] APNs para comandos e mensagens.
- [ ] Testar com entitlement de desenvolvimento em iPhone real (requer conta Apple Developer).

## P3 — compartilhamento de tela autorizado
- [ ] Android: MediaProjection com diálogo do sistema por sessão, indicador visível e botão "encerrar"; transporte WebRTC.
- [ ] Windows: Windows.Graphics.Capture (borda amarela do sistema) + aviso na bandeja.

## Fora de escopo por decisão (ver FEATURE_MATRIX)
Captura oculta, câmera ou microfone remotos, leitura de mensagens ou notificações de terceiros, palavras-chave em conversas, keylogging, ocultar o app.
