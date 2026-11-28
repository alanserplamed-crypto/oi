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
O `ui-test.mjs` espera que a família "Família Lab UI" / g1@lab.test ainda não exista.
