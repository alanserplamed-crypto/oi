# Laboratório: testar em dispositivos reais

Use apenas aparelhos próprios ou com autorização expressa, e só arquivos fictícios.

## 0. Jeito mais rápido (seu PC + HTTPS grátis)
1. Instale o **Docker Desktop** e o **cloudflared**. No Windows: `winget install --id Cloudflare.cloudflared`.
2. Baixe o projeto (`git clone` ou o ZIP do GitHub, branch `claude/parental-control-platform-9bq2h6`).
3. Na pasta do projeto, rode:
   - Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\lab-up.ps1`
   - Linux/macOS: `./scripts/lab-up.sh`
4. O script gera os segredos, sobe tudo e mostra o **login do superadmin** e a URL **https://….trycloudflare.com**. Abra essa URL no navegador e use a mesma no app do celular.

Limites: só funciona enquanto o PC e o script estiverem rodando, e a URL muda a cada execução. Os dados ficam no Docker do seu PC.

## 1. Subir o servidor manualmente (backend + painéis web)
Em um PC ou VPS com Docker:
```bash
git clone <repo> && cd oi && cp .env.example .env
# no .env:
#   POSTGRES_PASSWORD, JWT_SECRET     → openssl rand -base64 48
#   FILES_MASTER_KEY                  → openssl rand -base64 32  (guarde: sem ela os arquivos ficam ilegíveis)
#   BOOTSTRAP_ADMIN_EMAIL e BOOTSTRAP_ADMIN_PASSWORD → primeiro superadmin
docker compose up -d --build
curl http://localhost:8080/health
```
Sem Docker: `cd backend && npm ci && npm run dev`, com as mesmas variáveis exportadas.

**HTTPS (obrigatório para os celulares e para a câmera/microfone no navegador):**
```bash
cloudflared tunnel --url http://localhost:8080    # gera https://<algo>.trycloudflare.com (grátis, sem conta)
```
Abra essa URL no navegador: ela serve os dois painéis.
- **Console admin:** entre com o superadmin.
- **Painel familiar:** entre com a conta do responsável.

**TURN (WebRTC por 4G/5G):** sem TURN, sessões entre redes móveis e Wi-Fi costumam falhar. O diagnóstico mostra "Rota ICE" e o log mostra `webrtc_connection_failed`. Para ativar:
1. Numa máquina com IP público, defina `TURN_SECRET`, `TURN_EXTERNAL_IP` e `TURN_URLS=turn:<ip>:3478?transport=udp,turn:<ip>:3478?transport=tcp`.
2. Rode `docker compose --profile turn up -d`.
3. Libere UDP/TCP 3478 e UDP 49160–49200 no firewall.

O Cloudflare Tunnel **não** transporta TURN.

## 2. Instalar o APK supervisionado
GitHub → Actions → run mais recente do **CI** → artifact `child-android-debug-apk` (≈45 MB, inclui o libwebrtc). Instale com "fontes desconhecidas" permitido.

## 3. Roteiro do laboratório (preencha a tabela de resultados)
| # | Ação | Esperado |
|---|---|---|
| A1 | Console admin → Famílias → criar "Família Teste 1" com e-mail e senha do responsável | Família listada |
| A2 | Repita para uma 2ª família (teste de isolamento) | — |
| F1 | Responsável entra pelo mesmo endereço → "Adicionar perfil" → "+ Vincular dispositivo" | QR + código com contagem de 10 min |
| F2 | Celular: abra o app, informe a URL https e o código (ou escaneie o QR com a câmera do sistema), aceite o termo | Painel mostra "vinculado com sucesso" |
| F3 | No celular, conceda as permissões da lista (uso, acessibilidade, notificações, localização "o tempo todo", câmera, microfone, bateria sem restrição) | Permissões ficam ✓ na página do dispositivo |
| T1 | Página do dispositivo → **Testes individuais**: Conexão (ping) | `done` com latência em ms |
| T2 | Autodiagnóstico | JSON com câmeras, microfone, provedores de localização, energia e rede |
| T3 | Regras → "Alternar localização" → salvar; depois "Localização agora" | Ponto no mapa |
| T4 | Tocar alarme / Mensagem / Pausar / Liberar | Efeito visível no celular |
| T5 | Enviar logs técnicos | Logs aparecem na tabela e no console admin |
| M1 | Sessão ao vivo → Câmera → Solicitar | Celular mostra o pedido; após "Aceitar", o vídeo aparece no painel, com notificação "🔴 Transmitindo" e indicador verde do Android |
| M1b | Durante a sessão de câmera: "🔄 Alternar frente/verso", depois "Frontal" e "Traseira" | O vídeo troca de lente em ~1 s sem reconectar; o painel e a notificação do celular mostram a câmera ativa |
| M2 | Observe o diagnóstico por 2 min (Wi-Fi) e depois por 2 min (4G) | Anote latência, FPS, resolução, kbps, MB, perdas, rota ICE e bateria início → fim |
| M3 | Encerre pelo **celular** (botão ENCERRAR na notificação) | Painel mostra `ended` (por: device) |
| M4 | Microfone, com "Ativar som" no painel | Áudio audível; indicador de microfone no Android |
| M5 | Compartilhamento de tela | O Android mostra o diálogo do sistema; após confirmar, a tela aparece no painel |
| M6 | Solicite e toque em **Recusar** no celular | Painel mostra `declined` |
| M7 | Solicite e não responda por 60 s | `expired` |
| AR1 | No celular: "📁 Compartilhar arquivos" → escolher 1 foto, 1 vídeo e 1 PDF **fictícios** | Painel → Arquivos: miniaturas, reprodução e visualização |
| AR2 | Pesquisa por nome e filtro por categoria | Filtra corretamente |
| AR3 | Em outro app (Galeria), use "Compartilhar → Compartilhar com responsáveis" | Arquivo chega |
| AR4 | No celular, use "Parar de compartilhar" | Some do painel; o acesso retorna 404 |
| AR5 | Painel → Pedir arquivo… | Notificação no celular abre o seletor |
| AD1 | Console admin → Famílias → "Abrir painel…" com motivo e escopos | Faixa amarela "Sessão administrativa"; todas as funções disponíveis |
| AD2 | Responsável → seção "Acessos administrativos" → Revogar | O admin perde o acesso na hora |
| AD3 | Logado na Família 1, tente abrir a URL de um dispositivo da Família 2 | "Sem permissão" |

### Estabilidade das transmissões (v0.3.0) — preencher em cada aparelho/versão de Android
Anote em cada linha: modelo, versão do Android, Wi-Fi/4G, resultado e o que o painel mostrou em "Estado real da transmissão". Depois clique em "linha do tempo" na tabela de sessões e copie o conteúdo.

| # | Ação (com uma sessão de câmera ao vivo) | Esperado |
|---|---|---|
| E1 | Aperte Home (minimizar) e fique 2 min em outro app | Vídeo continua; notificação "🔴 Transmitindo…" e indicador verde do Android seguem visíveis |
| E2 | Abra a tela de apps recentes e arraste o app para fora | Vídeo continua. Se parar: anote o fabricante — o painel deve mostrar "O Android encerrou o app" depois que o app voltar |
| E3 | Apague a tela (botão de energia) por 2 min, câmera e depois microfone | Câmera: continua ou para com motivo registrado. Microfone: continua |
| E4 | Desligue o Wi-Fi com os dados móveis ligados (troca de rede) | Painel mostra "interrompida — reconectando" e volta sozinho em até ~15 s (sem TURN pode não voltar: anote "Rota ICE") |
| E5 | Modo avião por 20 s e depois desligue | Painel mostra interrupção com contagem regressiva; volta sozinho |
| E6 | Modo avião por mais de 70 s | Painel: "falhou — Celular desconectou do servidor (falha de conexão)"; alerta "🎥 Transmissão interrompida"; o celular mostra "Transmissão encerrada" e NÃO recomeça |
| E7 | Abra o app Câmera do Android durante a sessão de câmera e depois feche | Painel: "captura pausada — Câmera tomada por outro app"; ao fechar o app Câmera, o vídeo volta em ~5 s |
| E8 | Na notificação, arraste para dispensá-la (Android 14+) | A notificação volta na hora |
| E9 | Configurações > Apps > app > Notificações: desative | A sessão termina: "Notificação de transmissão desativada (indicador obrigatório)" |
| E10 | Configurações > Apps > app > Permissões > Câmera: negar durante a sessão | O Android fecha o app; ao reabrir, o painel mostra "Permissão revogada" (Android 11+) |
| E11 | Atalho de privacidade "Acesso à câmera" (Android 12+) durante a sessão | Esperado: "captura pausada" e depois "Câmera indisponível" (o app não consegue ler o estado do atalho) |
| E12 | Tela: no Android 14+, escolha "Compartilhar um app", depois troque de app | Painel mostra que o app compartilhado está oculto; volta ao reabrir |
| E13 | Tela: toque em "Parar compartilhamento" no chip/notificação do sistema | "falhou — O Android encerrou o compartilhamento de tela (sistema operacional)"; não recomeça |
| E14 | Painel: recarregue a página (F5) durante a sessão | O painel reanexa sozinho e o vídeo volta |
| E15 | Painel: "Encerrar sessão" | Celular para na hora e mostra "O responsável encerrou a transmissão"; nada recomeça |
| E16 | Celular: ENCERRAR na notificação | Painel avisa "Encerrada no celular (botão ENCERRAR) · voluntária"; nada recomeça |
| E17 | Configurações > Apps > app > Forçar parada | Ao reabrir o app: painel mostra "App forçado a parar pelo usuário" (Android 11+) |

Problemas comuns:
- **Xiaomi, Samsung e Huawei:** marque "Sem restrição" de bateria e "Início automático".
- **Android 13 ou superior:** em Configurações > Apps > app > ⋮, ative "Permitir configurações restritas" antes da Acessibilidade.
- **Pedido de transmissão sem tela de aceite:** com a Acessibilidade desligada, o Android bloqueia abrir telas em segundo plano. Toque na notificação "Pedido de transmissão".

## 4. Testes automatizados disponíveis
- `cd backend && npm test`: 36 testes de integração (8 de estabilidade de sessão).
- `backend/e2e`: E2E do painel e WebRTC num navegador real, incluindo `stability-test.mjs` (quedas de rede reais com iptables).
- `cd apps/child_android && ./gradlew :app:testDebugUnitTest`: motor de regras, contrato e `SessionSupervisor` (15 testes).
