# E2E do painel web (Playwright + Chromium)

Testes de integração do **painel** contra um servidor real. Não substituem os testes em aparelho Android:

- `ui-test.mjs`: o admin faz login e cria uma família, o responsável vincula um dispositivo (com QR), aparece o evento em tempo real, roda o teste de ping, o admin abre a família com acesso temporário (com aviso visível), a família enxerga o acesso, e as abas de admin, arquivos e regras são exercitadas. O "dispositivo" é um cliente do protocolo em Node.
- `rtc-test.mjs`: sessão WebRTC **real** entre o visualizador do painel e um peer num segundo Chromium que usa a câmera sintética do Chromium. Valida a sinalização via servidor, ICE, mídia, o diagnóstico (`getStats`), o encerramento e a gravação das estatísticas. **Não** valida a captura do Android (`MediaService.kt`).

```bash
# servidor de teste (banco descartável)
DATABASE_URL=postgres://pp:...@localhost/parental_platform_ui JWT_SECRET=<32+ chars> PORT=8098 \
FILES_MASTER_KEY=$(openssl rand -base64 32) BOOTSTRAP_ADMIN_EMAIL=root@lab.test BOOTSTRAP_ADMIN_PASSWORD=root-password-123 \
npx tsx src/index.ts &
cd e2e && OUT=/tmp node ui-test.mjs && OUT=/tmp node rtc-test.mjs
```
- `stability-test.mjs`: estabilidade das sessões ao vivo. Painel real + servidor real + WebRTC real entre dois contextos do Chromium. O "celular" é um peer que segue o **protocolo** do `MediaService.kt` (geração `gen`, `media_state`, `media_resume`), mas **não executa o código Kotlin**. Falhas reais: a rede de mídia é cortada com `iptables` (precisa de root; a porta do servidor, a do Postgres e a do proxy ficam liberadas), o WebSocket do celular é derrubado, a página é recarregada. Cenários S1–S9: quedas de 2, 8, 15 e 35 s; perda de sinalização de 5 s; recarregar o painel; encerramento remoto; encerramento voluntário no celular; celular sumido e rede de mídia caída por mais que a tolerância. Resultado em `$OUT/stability-results.json`. Rode o servidor com `MEDIA_RECONNECT_GRACE_SECONDS=45` (ou passe `GRACE_S`).

O `ui-test.mjs` espera que a família "Família Lab UI" / g1@lab.test ainda não exista.
