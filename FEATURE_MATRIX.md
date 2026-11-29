# Matriz de funcionalidades

Referência: pesquisa do FlashGet Kids em `docs/research/flashget-kids.md` (fontes citadas lá).
**Classificação** = viabilidade técnica/legal · **Estado** = situação no nosso código (`✅ testado` só quando há teste automatizado ou em aparelho; `🔧 implementado` = código pronto, falta teste em aparelho real).

| Funcionalidade (FlashGet) | Classificação | Android | Windows | iOS | Backend/App responsáveis |
|---|---|---|---|---|---|
| Conta, login, sessões | Viável | — | — | — | ✅ testado (integração) |
| Vinculação por código / QR | Viável | 🔧 código + deep link do QR | 🔧 bandeja ou CLI do instalador | 🔧 | ✅ backend · 🔧 app (QR + contagem regressiva) |
| Termo de consentimento no dispositivo | Viável (obrigatório para nós) | 🔧 | 🔧 | 🔧 | — |
| Múltiplos dispositivos / perfis | Viável | — | — | — | ✅ |
| Online/offline, bateria, permissões | Viável | 🔧 | 🔧 (bateria em notebooks) | 🔧 (só quando o app acorda) | ✅ |
| Alerta de desconexão | Viável | — | — | — | 🔧 job a cada 1 min (30 min offline) |
| Alerta de permissão desativada (adulteração) | Viável | 🔧 | 🔧 (agente fechado) | 🔧 | ✅ testado |
| Revogação de dispositivo | Viável | 🔧 limpa estado local | 🔧 | 🔧 | ✅ testado (WS fechado 4001, token inválido) |
| Comandos em tempo real + fila offline | Viável | 🔧 ping/locate/ring/message/lock | 🔧 ping/message/lock | ❌ (sem canal em segundo plano: precisa APNs) | ✅ testado |
| Localização sob demanda e periódica | Dependente de autorização | 🔧 LocationManager + FGS | n/a | 🔧 mudanças significativas | ✅ |
| Histórico no mapa | Viável | — | — | — | 🔧 mapa OSM + trajeto 24 h |
| Cercas (chegada/saída) | Parcialmente viável | via servidor | n/a | via servidor | ✅ testado (histerese por precisão) |
| SOS | Viável | 🔧 com localização | 🔧 bandeja | 🔧 | ✅ testado |
| Tocar o aparelho | Parcialmente viável | 🔧 alarme 15 s + aviso | n/a | ❌ sem API | ✅ |
| Relatório de uso por app (diário) | Viável (iOS: parcial) | 🔧 UsageStats | 🔧 janela em primeiro plano + ociosidade | ❌ só DeviceActivityReport no aparelho | ✅ |
| Limite diário total | Dependente de autorização | 🔧 | 🔧 tela de bloqueio | ❌ backlog (extensão DeviceActivity) | ✅ |
| Limite por app | Dependente de autorização | 🔧 | 🔧 encerra o processo | ❌ backlog | ✅ |
| Bloqueio de apps/jogos | Viável | 🔧 Acessibilidade | 🔧 encerra .exe | 🔧 shields (apps escolhidos no iPhone) | ✅ |
| Horários (sono/estudo/custom, atravessando meia-noite) | Viável | 🔧 ✅ motor testado | 🔧 ✅ motor testado | 🔧 | ✅ |
| Pausar agora | Viável | 🔧 | 🔧 tela cheia + bloqueio da sessão se o agente morrer | 🔧 | ✅ |
| Pedido de mais tempo → aprovação | Viável | 🔧 tela de bloqueio | 🔧 | 🔧 | ✅ testado |
| Mensagem para o dispositivo | Viável | 🔧 notificação | 🔧 balão | ❌ (APNs) | ✅ |
| Bloqueio de sites | Necessita PoC (Android) | ❌ backlog: VpnService DNS local | 🔧 arquivo hosts (✅ lógica testada) | 🔧 ManagedSettings webContent | ✅ |
| SafeSearch forçado | Viável | ❌ backlog | 🔧 Google/Bing/DDG/YouTube via hosts | parcial (filtro adulto `.auto()`) | ✅ |
| Categorias de sites / malware | Necessita PoC | ❌ backlog (lista de bloqueio DNS) | ❌ backlog | ❌ | campo no contrato |
| Lista de apps instalados | Parcialmente viável | ❌ backlog | ❌ backlog | inviável | — |
| Proteção contra desinstalação | Necessita PoC | ❌ backlog (Device Admin + alerta) | conta padrão + serviço | ❌ backlog (`denyAppRemoval`) | — |
| Compartilhamento de tela ao vivo | Viável **com consentimento por sessão** | 🔧 aceite no app + diálogo MediaProjection do sistema + notificação "Encerrar" + WebRTC | ❌ backlog (Windows.Graphics.Capture) | ReplayKit iniciado pela criança (backlog) | ✅ sinalização testada · 🔧 visualizador validado com peer Chromium |
| Câmera ao vivo autorizada | Viável **somente com aceite no aparelho** (alternativa à "câmera remota" do FlashGet) | 🔧 Camera2 via WebRTC, FGS `camera`, indicador do Android | n/a | inviável (sem API) | idem |
| Microfone ao vivo autorizado | Viável **somente com aceite no aparelho** (alternativa à "escuta ambiente") | 🔧 FGS `microphone`, indicador do Android | n/a | inviável | idem |
| Estabilidade das sessões ao vivo (reconexão, estado real, motivos, sem reinício após encerramento voluntário) | Viável, com limites do Android (ver `docs/media-stability.md`) | 🔧 `SessionSupervisor` + PeerConnection por geração + wake/Wi-Fi lock + post-mortem (11+) | n/a | n/a | ✅ servidor e painel testados com quedas de rede reais |
| Diagnóstico de mídia (latência, FPS, resolução, bitrate, dados, perdas, rota ICE, bateria) | Viável | 🔧 stats do encoder + bateria a cada 3 s | — | — | ✅ painel (getStats) validado |
| Arquivos compartilhados (fotos, vídeos, documentos) | Viável via seletor oficial | 🔧 Photo Picker / SAF / menu Compartilhar; sem permissão de armazenamento | ❌ backlog | ❌ backlog (PHPicker/Document picker) | ✅ criptografia em repouso, busca, categorias, revogação, registro de acessos |
| Acesso a toda a galeria / pastas de outros apps | **Restrita — não implementar** | — | — | — | — |
| Painel administrativo + acesso temporário às famílias | Viável | — | — | — | ✅ testado (grants com escopo, auditoria, revogação pela família) |
| Logs técnicos remotos | Viável | 🔧 buffer + upload automático de erros | ❌ backlog | ❌ | ✅ testado |
| Capturas silenciosas (Snapshot) | **Restrita — não implementar** | — | — | — | — |
| Câmera remota **sem aceite** | **Restrita — não implementar** (substituída pela sessão autorizada acima) | — | — | — | — |
| Escuta ambiente / gravação **sem aceite** | **Restrita — não implementar** (substituída pela sessão autorizada acima) | — | — | — | — |
| Espelhar notificações / mensagens de terceiros | **Restrita — interceptação** | — | — | — | — |
| Palavras-chave em conversas/telas | **Restrita — equivale a keylogging** | — | — | — | — |
| SMS, chamadas, contatos | **Restrita** | — | — | — | — |
| Ocultar ícone | **Restrita — viola políticas (stalkerware)** | ícone + notificação permanentes | ícone na bandeja | — | — |
| Supervisão iOS via MDM/USB | Inviável no MVP | — | — | — | — |

Limitações conhecidas por plataforma estão em `PROJECT_STATUS.md` e `SECURITY.md`.
