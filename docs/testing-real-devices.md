# Testar em aparelhos reais (meta 1: dois celulares vinculados)

Use apenas aparelhos próprios ou com autorização expressa.

## 1. Subir o backend com HTTPS (custo zero)
No seu computador (Linux, macOS ou Windows com Docker):
```bash
git clone <repo> && cd oi
cp .env.example .env
# edite .env: POSTGRES_PASSWORD=<senha forte>  JWT_SECRET=<saída de: openssl rand -base64 48>
docker compose up -d --build
curl http://localhost:8080/health        # → {"ok":true}
```
Para os celulares alcançarem o servidor com TLS, use um túnel gratuito da Cloudflare, sem conta:
```bash
cloudflared tunnel --url http://localhost:8080
# copie a URL https://<algo>.trycloudflare.com exibida
```
A URL muda a cada execução do túnel. Para algo fixo, use domínio próprio com Caddy ou um túnel nomeado.

**Alternativa só na rede local:** use `http://<IP-do-PC>:8080`. Funciona no APK supervisionado de debug e no agente Windows. O app dos responsáveis de release exige https; para http, rode `flutter run` em modo debug.

## 2. Baixar os apps
Em GitHub → Actions → último run do workflow **CI** → *Artifacts*:
- `child-android-debug-apk`: instale no celular da criança.
- `parent-app-apk`: instale no celular do responsável.
- `child-windows`: `PPService.exe`, `PPAgent.exe` e os scripts `install.ps1` e `uninstall.ps1`.

Permita "instalar apps desconhecidos" no Android. Se o Play Protect avisar, é porque o app não está publicado e é assinado com chave de desenvolvimento.

## 3. Roteiro de teste (anote o resultado de cada passo)
| # | Ação | Esperado |
|---|---|---|
| 1 | App responsáveis: informe a URL, crie a conta e depois um perfil ("João") | Perfil aparece na lista |
| 2 | Toque em "Adicionar dispositivo" | QR, código XXXX-XXXX e contagem de 10 min |
| 3 | Celular da criança: abra o app, informe a URL e o código, marque o consentimento e toque em Vincular | Tela "Dispositivo supervisionado" e notificação permanente |
| 4 | No app do responsável | Mostra "foi vinculado!"; dispositivo online com bateria |
| 5 | Criança: conceda as permissões da lista (Acesso ao uso, Acessibilidade, Notificações, Localização "o tempo todo", bateria sem restrição) | Itens viram ✅; o responsável vê as permissões |
| 6 | Responsável: "Testar conexão" | Snackbar "concluído" em 1–2 s |
| 7 | Regras → ativar localização → salvar → "Localizar agora" | Pino no mapa |
| 8 | "Tocar" / "Mensagem" | Alarme ou notificação na criança |
| 9 | Regras → bloquear um app usado hoje → salvar → criança abre o app | Tela "Pausa" na hora |
| 10 | Bloqueio → "Pedir mais 15 min" → responsável aprova em Alertas | Criança recebe "Pedido aprovado" (para limites) |
| 11 | Criança: SOS | Alerta SOS com localização no responsável |
| 12 | Modo avião na criança por mais de 30 min | Alerta "Dispositivo desconectado"; ao voltar, comandos pendentes são executados |
| 13 | Criança desativa a Acessibilidade | Alerta "Permissão desativada" |
| 14 | Responsável desvincula | Notificação "Supervisão encerrada"; app volta à tela de vinculação |

Problemas comuns:
- Xiaomi, Samsung e Huawei matam serviços em segundo plano: ative "Sem restrição" de bateria e "Início automático". Mande o modelo e a versão do Android se a conexão cair.
- No Android 13 ou superior, a Acessibilidade de APK fora da loja vem bloqueada. Libere em Configurações > Apps > parental-platform > ⋮ > "Permitir configurações restritas".

## 4. Windows
1. Crie uma conta **padrão** (não administrador) para a criança.
2. Em PowerShell **como administrador**, na pasta baixada:
   `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Server https://<url> -Code XXXXXXXX`
3. Faça login na conta da criança: o ícone de escudo aparece na bandeja.
4. Teste: bloquear `notepad.exe`, que deve ser encerrado em até 2 s; limite diário de 1 min, que deve mostrar a tela de pausa; site bloqueado `example.com`; "Pausar agora".

## 5. iOS (depende do contratante)
Requisitos:
- Conta Apple Developer (paga, US$ 99/ano), que precisa da sua autorização.
- Solicitação do entitlement **Family Controls (Distribution)** à Apple.
- iPhone da criança cadastrado como criança no Compartilhamento Familiar.

Para desenvolvimento é possível usar o entitlement de desenvolvimento com Xcode e o próprio iPhone. Gere o projeto com `cd apps/child_ios && xcodegen generate` e abra no Xcode.
