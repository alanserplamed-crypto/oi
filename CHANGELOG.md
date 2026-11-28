# Changelog

## 0.1.0 — 2026-11-28
- Backend com autenticação (Argon2id, JWT + refresh rotativo), famílias, perfis e vinculação por código/QR de uso único.
- Canal WebSocket com presença, comandos com fila offline, regras versionadas com push, uso diário, localização, cercas com alertas, SOS, pedidos de tempo com aprovação, alerta de permissão perdida e de desconexão, auditoria e retenção.
- App Android supervisionado (Kotlin) com serviço em primeiro plano visível, termo de consentimento, Acessibilidade para aplicar bloqueios, horários e limites offline, UsageStats, localização, comandos (ping/locate/ring/message/lock) e SOS.
- App dos responsáveis (Flutter): login, perfis, vinculação com QR, painel em tempo real, dispositivo (comandos, mapa, uso), editor de regras e alertas.
- Agente Windows (.NET 10): serviço SYSTEM com encerramento de programas bloqueados, filtro de sites e SafeSearch via hosts, tela de pausa e vigia, mais agente de bandeja visível.
- App iOS supervisionado (Swift) usando FamilyControls/ManagedSettings, ainda não compilado localmente.
- CI do GitHub Actions gerando APKs e o pacote Windows.
- Pesquisa técnica do FlashGet Kids e matriz de funcionalidades.
