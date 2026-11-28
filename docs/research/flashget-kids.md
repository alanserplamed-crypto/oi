# Pesquisa técnica: FlashGet Kids (concorrente de referência)

> Data da pesquisa: 2026-11-28. Fornecedor: Hongkong FlashGet Network Technology Co., Limited.
> Método: páginas do fornecedor obtidas com `curl` (inglês e `/pt/`), além de resultados de WebSearch.
> **Limitações de acesso:** `apps.apple.com` e `play.google.com` foram bloqueados pelo proxy (HTTP 403). Os dados das lojas vêm, portanto, de snippets de busca e de agregadores (AppBrain, Similarweb, chrome-stats).
> Vários artigos da Central de Ajuda (`/flashget-parental-control-getting-started`, `/how-to-enable-full-mode-on-ios-device`, `/how-to-enable-accessibility-on-flashget-kids-for-child`, `/how-to-acquire-a-binding-code` etc.) redirecionam para `www.flashget.com/signin` quando acessados via `curl`. O conteúdo deles foi obtido **somente por snippets de busca** e está marcado como "(via busca)".
>
> Convenções:
> - **[F]** = afirmação do fornecedor (marketing ou FAQ).
> - **[I]** = inferência técnica nossa sobre a API Android/iOS provável. O fornecedor não publica a arquitetura, então toda [I] fica sujeita a confirmação, por exemplo por análise do manifesto do APK (não feita aqui).
> - **não verificado** = não encontramos evidência.

---

## 0. Visão geral do produto

- **Dois apps, um por papel.**
  - Pai/mãe: "FlashGet Kids: parental control", pacote `com.flashget.parentalcontrol`, Android 7.0+, no Google Play desde maio de 2023, faixa de 10.000+ instalações segundo o AppBrain (https://www.appbrain.com/app/flashget-kids-parental-control/com.flashget.parentalcontrol). No iOS, id1671930660, exige iOS 15+ (https://apps.apple.com/app/id1671930660, via busca).
  - Criança no Android: "FlashGet Kids for child", **distribuído fora do Google Play** e baixado em `flashget.app`. A FAQ diz: *"For Android, get the latest child app from flashget.app; for iPhone or iPad, update FlashGet Kidsafe through the App Store"* (https://parental-control.flashget.com/troubleshooting-faqs). O guia de início também afirma que o app infantil não está na Play Store e que é preciso permitir "fontes desconhecidas" (https://parental-control.flashget.com/flashget-parental-control-getting-started, via busca).
  - Criança no iOS: "FlashGet Kidsafe", id6503334105, nota 2,2/5 com 18 avaliações (via busca). A descrição informa que a instalação *"requires you to install a special MDM profile"* (https://apps.apple.com/app/id6503334105, via busca).
- **Planos [F].** Os planos Free, Mensal, Trimestral e Anual cobrem 1, 2, 5 e 10 dispositivos infantis, respectivamente. Há trial de 3 dias, e depois dele os recursos gratuitos continuam disponíveis (https://parental-control.flashget.com/general-faqs). Na App Store, os preços aparecem como US$ 8,99/mês e US$ 59,99/ano, com variação por região (via busca).
- **Conta [F].** Cada dispositivo infantil fica ligado a uma única conta, e só um telefone de responsável pode estar logado por vez. Logar em outro aparelho desloga o anterior. Gravações salvas localmente não migram de aparelho (https://parental-control.flashget.com/general-faqs).
- **Requisitos [F].** Não exige root nem jailbreak. Os dois aparelhos precisam de internet, e o app infantil no Android precisa rodar em segundo plano (https://parental-control.flashget.com/general-faqs).

---

## 1. Funcionalidades

A tabela abaixo segue o menu "Features" do site: Activity View, Location View, Screen Time, Tracking App, App Blocker, Notifications, Daily Usage, Camera View, Screen View, Snapshot e Browser Monitoring (https://parental-control.flashget.com/). Todas as páginas de recurso exibem o selo "Available on: iPhone/iPad, Android". A FAQ, porém, restringe vários desses recursos no iOS (veja a §3).

### 1.1 Activity View ("Monitoramento ao vivo")

Este é o recurso guarda-chuva que reúne Camera View, Screen View e Surrounding Sound. Ele também inclui "Control Flash", que liga ou desliga o flash do aparelho da criança (https://parental-control.flashget.com/activity-view). Na versão em português, aparece como "Monitoramento ao vivo", "Câmera remota" e "Áudio unidirecional" (https://parental-control.flashget.com/pt/).

### 1.2 Screen View / Screen Mirroring (espelhamento de tela em tempo real)

- **Como funciona [F].** Espelha a tela da criança em tempo real e permite tirar screenshots. No app: Dashboard > "Live Monitoring" > "Screen Mirroring" (https://parental-control.flashget.com/screen-view, https://parental-control.flashget.com/screen-mirroring).
- **Permissão [F].** A Acessibilidade é exigida para *"Screen Mirroring, Snapshot, Remote Camera, Screen Time, Keyword Detection, and Daily Usage"* (https://parental-control.flashget.com/how-to-enable-accessibility-on-flashget-kids-for-child, via busca).
- **Android [I].** A captura provavelmente usa `MediaProjection`, que exige consentimento do sistema. No Android 14+ o consentimento vale por sessão e o processo precisa de um foreground service do tipo `mediaProjection`. É provável que a `AccessibilityService` seja usada para aceitar automaticamente o diálogo de consentimento ou como alternativa via `AccessibilityService.takeScreenshot()` (API 30+). O fornecedor admite que *"a brief flash of the screenshot permission on the child's phone appears, then quickly disappears"* (https://parental-control.flashget.com/snapshot). Isso indica um diálogo de consentimento confirmado automaticamente [I].
- **iOS [F].** O compartilhamento de tela *"needs your child's approval"* (https://parental-control.flashget.com/troubleshooting-faqs). [I] O mecanismo provável é um ReplayKit Broadcast Upload Extension, iniciado pela própria criança. Não existe API pública de iOS que permita capturar a tela de outro app sem ação do usuário.

### 1.3 Snapshot (capturas de tela e de câmera)

- **Como funciona [F].** Faz capturas de tela sob demanda. Uma função de capturas com timer (a cada 15, 30, 45 ou 60 min) é anunciada como *"upcoming"*. Também faz fotos com a câmera frontal ou traseira (https://parental-control.flashget.com/snapshot).
- **Offline [F].** A captura de tela não funciona com o aparelho offline, com a tela bloqueada ou sem as permissões. A captura de câmera também falha se outro app estiver usando a câmera (mesma URL).
- **Indicadores [F].** Em Androids recentes, aparece o ponto verde de câmera (mesma URL).
- **Android [I].** Usa as mesmas APIs do item 1.2, somadas a `Camera2`/CameraX em um foreground service do tipo `camera`.

### 1.4 Camera View (câmera remota ao vivo)

- **Como funciona [F].** O responsável ativa remotamente a câmera frontal ou traseira e recebe vídeo ao vivo, com a opção de áudio ambiente e controle do flash (https://parental-control.flashget.com/camera-view, https://parental-control.flashget.com/activity-view).
- **iOS [F].** *"Camera Viewing is available on Android, while iPhone screen sharing requires your child's approval"* (https://parental-control.flashget.com/troubleshooting-faqs). Ou seja, **não há câmera remota no iOS**, apesar do selo "Available on iPhone".
- **Android [I].** Usa um foreground service com `foregroundServiceType="camera"` e as permissões `CAMERA` e `FOREGROUND_SERVICE_CAMERA` (Android 14+). Desde o Android 11, câmera e microfone só podem ser acessados em segundo plano se o FGS tiver sido iniciado de forma "while-in-use". A forma de contornar isso a partir de um comando remoto **não foi verificada** (pode envolver `SYSTEM_ALERT_WINDOW` ou acessibilidade). O app pede "Allow display over other apps" (via busca, https://parental-control.flashget.com/how-to-turn-on-phone-permission-on-your-kids-device).

### 1.5 Surrounding Sound / One-way Audio (escuta ambiente) e gravação

- **Como funciona [F].** O responsável ouve o som ambiente ao redor do celular da criança e pode gravá-lo. As gravações ficam em "Me > My Recordings" (https://parental-control.flashget.com/how-to-live-listen-to-android-phone-surroundings-remotely, https://parental-control.flashget.com/activity-view). Segundo o fornecedor, o recurso *"does not record phone calls"* (https://parental-control.flashget.com/general-faqs).
- **iOS [F].** *"On iPhone, ambient sound is available only during an approved screen-sharing session"* (https://parental-control.flashget.com/general-faqs).
- **Android [I].** Usa `RECORD_AUDIO` com um FGS do tipo `microphone`. O indicador de microfone aparece desde o Android 12.
- **Reclamações.** Há avaliações relatando que o microfone ou a escuta não funcionam mesmo com todas as permissões concedidas (snippet de busca sobre https://chrome-stats.com/d/com.flashget.parentalcontrol e da App Store).

### 1.6 Notifications Tracker (sincronização de notificações)

- **Como funciona [F].** Espelha para o responsável as notificações recebidas pela criança, *"including app notifications and text messages"*. A intenção declarada é saber *"who they've been chatting with through notifications from social media apps"* (https://parental-control.flashget.com/notifications).
- **Android [I].** Usa `NotificationListenerService`, ativado em "Acesso a notificações". O fornecedor confirma que esse acesso e a Acessibilidade ficam bloqueados por "Restricted setting" no Android 13+ em apps sideloaded. O usuário precisa liberar "Allow restricted settings" antes (https://parental-control.flashget.com/why-cant-i-grant-notification-access-and-accessibility-permission-in-flashget-kids, via busca).
- **iOS.** O site afirma que funciona "on iPhone and Android devices" (https://parental-control.flashget.com/). Já a FAQ restringe as notificações de apps aos *"supported Android devices"* (https://parental-control.flashget.com/general-faqs). **No iOS não existe API pública para ler notificações de outros apps.** Consideramos a alegação para iPhone **não verificada e tecnicamente improvável**.

### 1.7 Keyword Detection / Alerts / verificação de imagens

- **Como funciona [F].** O responsável define palavras-chave, e o app alerta quando elas aparecem em WhatsApp, TikTok, Instagram etc. (https://parental-control.flashget.com/a-guide-to-social-media-spy-apps, via busca). Existe ainda uma função de "SMS Safety" que identifica spam e aceita palavras-chave customizadas (notas de versão no APKMirror, https://www.apkmirror.com/?p=11241419, via busca). A FAQ cita *"Android keyword alerts, image checks, and website restrictions"* e diz que os alertas aparecem quando a criança acessa conteúdo impróprio (https://parental-control.flashget.com/general-faqs, https://parental-control.flashget.com/).
- **Android [I].** A leitura de texto de outros apps provavelmente é feita via `AccessibilityService` (o fornecedor lista Keyword Detection entre os recursos que dependem dela), junto com o conteúdo das notificações. A forma de "image checks" **não foi verificada**: pode ser classificação on-device das capturas.
- **iOS:** indisponível segundo a FAQ, que fala em "Android keyword alerts".

### 1.8 Location View: localização em tempo real, histórico e geocerca

- **Como funciona [F].** Mostra a localização em tempo real sobre Google Maps, guarda um histórico ou linha do tempo ("Route History") e tem geocercas com alertas de entrada e saída. Também é possível definir uma faixa de horário para a geocerca (https://parental-control.flashget.com/location-view).
- **Android [I].** Usa `FusedLocationProviderClient` com `ACCESS_FINE_LOCATION` e `ACCESS_BACKGROUND_LOCATION`, além de um FGS do tipo `location`, e provavelmente a `GeofencingClient` ou uma avaliação de geocerca no servidor. Os agregadores listam as permissões de localização precisa, câmera e armazenamento (https://chrome-stats.com/d/com.flashget.parentalcontrol, via busca).
- **iOS [F].** No "Standard Mode" (sem computador), estão disponíveis *"Real-time Location, Geofence, and Route History"* (https://parental-control.flashget.com/how-to-enable-full-mode-on-ios-device, via busca). [I] Usa Core Location com autorização "Always" e significant-change ou region monitoring.

### 1.9 Screen Time: limites, agendas e bloqueio

- **Como funciona [F].** Permite limite diário, agendas separadas para escola, hora de dormir e tempo livre, pausas agendadas e limites por app (https://parental-control.flashget.com/general-faqs). Também permite bloquear o aparelho ao entrar ou sair de uma geocerca e bloquear a tela na hora (https://parental-control.flashget.com/screen-time).
- **Android [I].** A medição usa `UsageStatsManager`, com a permissão "Usage access" (`PACKAGE_USAGE_STATS`), confirmada pelo fornecedor (https://parental-control.flashget.com/how-to-turn-on-user-usage-permission, via busca). A aplicação das regras provavelmente combina a detecção do app em primeiro plano via `AccessibilityService` (`TYPE_WINDOW_STATE_CHANGED`) com um overlay de bloqueio (`SYSTEM_ALERT_WINDOW`) ou com o retorno à home via `performGlobalAction`. Não há evidência de uso de Device Owner ou `DevicePolicyManager` (**não verificado**).
- **iOS [F].** Os controles de tempo de tela, apps e web estão listados para iPhone, mas *"some features require Premium, Full Mode setup with a computer, or both"* (https://parental-control.flashget.com/troubleshooting-faqs). [I] O fornecedor usa perfil MDM. Não sabemos se usa também FamilyControls/ManagedSettings (**não verificado**).

### 1.10 App Blocker

- **Como funciona [F].** Bloqueia apps individualmente ou por categoria. Também permite bloqueio por horário (por exemplo, "durante a aula") e por zona geográfica ("blocking zones"), além de um "strict mode". A criança pode solicitar acesso, e o responsável libera enviando um código de verificação (https://parental-control.flashget.com/app-blocker).
- **Android [I].** Usa a mesma técnica de Accessibility e overlay descrita no item 1.9.
- **iOS [I].** Pode usar a restrição de apps via MDM (perfil de restrições), `ManagedSettingsStore.application.blockedApplications` ou ambos (**não verificado**).

### 1.11 Tracking App (lista de apps instalados)

- **Como funciona [F].** Mostra o nome e a data de instalação de cada app, os apps mais usados e as notificações por app. Também permite filtrar notificações de apps específicos (https://parental-control.flashget.com/tracking-app).
- **Android [I].** Usa `PackageManager.getInstalledPackages`, o que exige `QUERY_ALL_PACKAGES` ou `<queries>` (no Play, a permissão é restrita e precisa de declaração). O fornecedor tem um guia "how to turn on app list permission" (https://parental-control.flashget.com/how-to-turn-on-app-list-permission, via busca), provavelmente para a permissão de "obter lista de apps" de ROMs como a MIUI [I].
- **iOS.** A página cita *"Tracking Apps require iOS 14.5 or later"* e "Settings > Privacy > Tracking" (https://parental-control.flashget.com/tracking-app). Isso parece confundir com o App Tracking Transparency, que não serve para listar apps. **A lista de apps no iOS não foi verificada.** Via FamilyControls só se obtêm tokens opacos.

### 1.12 Daily Usage (relatório diário)

- **Como funciona [F].** O relatório diário traz tempo de tela, percentual por app, top apps, contagem de notificações, uso de dados móveis, deslocamentos do dia e frequência de cruzamento de geocercas (https://parental-control.flashget.com/daily-usage). O site também menciona *"battery life"* nas estatísticas (snippet de busca). **Um alerta de bateria baixa não foi verificado.**
- **Android [I].** Usa `UsageStatsManager`, `NetworkStatsManager` (dados móveis por app) e `NotificationListenerService` (contagem de notificações). O fornecedor associa o Daily Usage à Acessibilidade.
- **iOS [I].** O equivalente seria `DeviceActivityReport` (extensão), que só renderiza os dados no próprio aparelho, sem exportá-los crus. A forma como o fornecedor faz isso no iOS **não foi verificada**.

### 1.13 Browser Monitoring / filtro web

- **Como funciona [F].** Mostra o histórico de navegação "em tempo real", o monitoramento de buscas, listas negra e branca de URLs, filtro por categoria e "search engine" (https://parental-control.flashget.com/browser-monitoring).
- **Android [I].** A leitura da URL provavelmente vem da barra de endereços via `AccessibilityService` (o mais comum nesse tipo de app). A alternativa seria `VpnService` com filtragem de DNS/SNI. **Não verificado** qual dos dois. Não encontramos menção a VPN nas páginas do fornecedor.
- **iOS [I].** Pode usar o filtro de conteúdo web via MDM (`com.apple.webcontent-filter`), `ManagedSettingsStore.webContent` ou ambos. Segundo o próprio fornecedor, o Screen Time da Apple não oferece filtro por palavra-chave (via busca).

### 1.14 Chamadas, contatos e outros

- **Telefone e contatos [F].** Há guias para as permissões "Phone" (controle de chamadas) e "Contacts" (https://parental-control.flashget.com/how-to-turn-on-phone-permission-on-your-kids-device, https://parental-control.flashget.com/how-to-turn-on-contacts-permission-on-your-kids-device, via busca). A página de espelhamento cita "Call Monitoring" com histórico de chamadas (https://parental-control.flashget.com/screen-mirroring). [I] Usa `READ_CALL_LOG` e `READ_CONTACTS`, ambas restritas pelo Play.
- **SOS:** **não verificado** como recurso do FlashGet Kids. As páginas sobre SOS no site falam de outro app, o "My SOS Family" (https://parental-control.flashget.com/my-sos-family-app).
- **"Encontrar o celular" / tocar alarme:** **não verificado**. Não encontramos esse recurso no Kids. O produto irmão "FlashGet Finder" é um app antirroubo que usa Acessibilidade para "Fake Shutdown and Lock Screen" (https://parental-control.flashget.com/finder-privacy-policy, via busca).
- **Ocultar ícone [F].** No dashboard do app infantil há um toggle "Hide Icon". Com ele ligado, o app é reaberto pela URL `flashget.app/openkids` no navegador (help center, via busca, https://parental-control.flashget.com/how-to-hide-an-app-on-iphone-and-android). Isso conflita com a política do Google Play (veja a §4.3). Esse é provavelmente um dos motivos de o app infantil ficar fora do Play [I, não confirmado pelo fornecedor].

---

## 2. Fluxo de pareamento (binding)

**Responsável (qualquer SO) [F]:**
1. Instala o "FlashGet Kids" (Play ou App Store).
2. Cria uma conta FlashGet por e-mail, com código de verificação (https://parental-control.flashget.com/troubleshooting-faqs).
3. No dashboard, toca em "+" ou "Add" para gerar um **código de vinculação de 9 dígitos** (https://parental-control.flashget.com/how-to-acquire-a-binding-code e https://parental-control.flashget.com/flashget-parental-control-getting-started, via busca).

**Criança no Android [F, via busca no getting-started e no help center]:**
1. Baixa o APK de `flashget.app`, fora do Play.
2. Autoriza "Install unknown apps" para o navegador. Se o Google Play Protect alertar, o fornecedor orienta *"Tap 'Got it'… turn off Wi-Fi and Mobile data; then move to install"*. Na prática, isso contorna a verificação online do Play Protect, o que é um sinal de risco (https://parental-control.flashget.com/how-to-download-flashget-kids, via busca).
3. Abre o "FlashGet Kids for child" (Android 7.0+), digita o código de 9 dígitos e toca em "Next" e depois "Confirm".
4. Faz o onboarding de permissões, uma por uma:
   - Acessibilidade.
   - Acesso a notificações.
   - Acesso ao uso (Usage access).
   - Sobrepor a outros apps.
   - Telefone e contatos.
   - Localização (incluindo em segundo plano).
   - Câmera e microfone.
   - "App list" (ROMs específicas).
   - Desligar "Remove permissions if app is unused" (ou "Pause app activity if unused" na Xiaomi) (https://parental-control.flashget.com/what-to-do-if-the-flashget-kids-app-permissions-are-turned-off-automatically, via busca).
   - No Android 13+, liberar antes "Allow restricted settings".
5. Opcionalmente, liga o "Hide Icon".

**Criança no iOS [F]:**
1. Instala o "FlashGet Kidsafe" pela App Store e vincula com o código de 9 dígitos.
2. Instala o perfil MDM (https://apps.apple.com/app/id6503334105, via busca).
3. Nesse ponto, o aparelho está em **Standard Mode**: localização, geocerca e histórico de rotas.
4. **Full Mode**, que desbloqueia o restante:
   - O responsável instala o "FlashGet Kids Connector" num computador e clica em "Enable Full Mode", que gera um **código de pareamento de 6 dígitos**.
   - Conecta o iPhone por USB e clica em "Start".
   - O iPhone reinicia e passa a ser "gerenciado" (https://parental-control.flashget.com/how-to-enable-full-mode-on-ios-device, via busca).
   - Aviso do próprio fornecedor: um código errado pode vincular o aparelho à conta de um estranho (mesma URL).
   - [I] O fluxo lembra a *supervisão* via Apple Configurator. Não verificamos se há apagamento do aparelho (a supervisão tradicional apaga).
5. A FAQ distingue os dois códigos: o de 6 dígitos (Full Mode) e o de 9 dígitos (binding) (https://parental-control.flashget.com/troubleshooting-faqs).

---

## 3. Diferenças entre Android e iOS

| Aspecto | Android (FlashGet) | iOS (FlashGet Kidsafe) |
|---|---|---|
| Distribuição do app infantil | APK fora do Play | App Store + perfil MDM, com Full Mode via computador |
| Base técnica provável | Accessibility, NotificationListener, UsageStats, MediaProjection e FGS [I] | MDM (perfil) e Core Location, com supervisão no Full Mode [I]. Uso de FamilyControls **não verificado** |
| Câmera remota | Sim [F] | Não [F] |
| Áudio ambiente | Sim (One-way Audio) [F] | Só durante um compartilhamento de tela aprovado pela criança [F] |
| Tela ao vivo | Sim, com consentimento automatizado [I] | Só com aprovação da criança [F] |
| Notificações e palavras-chave | Sim [F] | Não ("Android keyword alerts") [F] |
| Localização e geocerca | Sim | Sim, já no Standard Mode [F] |
| Tempo de tela, apps e web | Sim | Sim, mas parte exige Premium, Full Mode ou ambos [F] |

Fontes: https://parental-control.flashget.com/troubleshooting-faqs, https://parental-control.flashget.com/general-faqs.

**Frameworks da Apple para controle parental (base para o nosso app iOS):**
- **FamilyControls.** Faz a autorização (`AuthorizationCenter.requestAuthorization(for: .child)` em aparelho de uma criança do Family Sharing, ou `.individual`) e oferece o `FamilyActivityPicker`, que devolve **tokens opacos** de apps, categorias e domínios. O app nunca recebe bundle IDs nem nomes em claro.
- **ManagedSettings.** `ManagedSettingsStore` aplica escudos (shields) em apps, categorias e web e bloqueia a remoção do app (`application.denyAppRemoval`). A personalização é feita via `ShieldConfigurationDataSource` e `ShieldActionDelegate`.
- **DeviceActivity.** `DeviceActivityCenter.startMonitoring` cria agendas e eventos de limite. A `DeviceActivityMonitor` extension reage a `intervalDidStart/End` e `eventDidReachThreshold`. Já a `DeviceActivityReport` extension renderiza o uso **somente no aparelho**, num sandbox sem rede.
- **Entitlement `com.apple.developer.family-controls`.** O de desenvolvimento é livre. Para TestFlight ou App Store, é preciso pedir a versão "Distribution" pelo formulário https://developer.apple.com/contact/request/family-controls-distribution. Relatos no fórum indicam espera de dias a mais de um mês e escopo hoje por *team*. As extensões (Monitor, Report, Shield) também precisam ser cobertas (https://developer.apple.com/forums/thread/829311, https://developer.apple.com/forums/thread/809190, https://developer.apple.com/forums/thread/826592).
- **Limites intransponíveis sem MDM.** Não há API para ler notificações, SMS ou conteúdo de outros apps, nem câmera ou microfone em segundo plano. A captura de tela só funciona com ReplayKit iniciado pelo usuário. Localização contínua exige "Always" e mostra indicador.

---

## 4. Limitações, reclamações e restrições de política

### 4.1 Limitações declaradas e comportamento offline
- **Internet [F].** Os dois aparelhos precisam de internet, e o da criança precisa estar ligado. *"fresh data isn't available while the child's device is offline"* (https://parental-control.flashget.com/general-faqs). Snapshot e câmera não funcionam offline nem com a tela bloqueada (https://parental-control.flashget.com/snapshot).
- **Regras sem internet:** **não verificado** se o bloqueio por agenda ou limite continua sendo aplicado com o aparelho offline.
- **Permissões revogáveis [F].** A criança pode desligar permissões ou desinstalar o app. O suporte não consegue reativá-las remotamente, e o painel só mostra o status delas (https://parental-control.flashget.com/general-faqs, https://parental-control.flashget.com/troubleshooting-faqs). Não encontramos proteção contra desinstalação no Android (**não verificado**).
- **Segundo plano [F].** No Android, o app infantil precisa rodar em segundo plano com as permissões (https://parental-control.flashget.com/general-faqs). O próprio fornecedor recomenda checar se o app não foi *"removed, paused, or restricted due to battery-saving profiles"* (https://parental-control.flashget.com/what-should-parents-do-when-a-child-keeps-changing-settings-or-turning-off-restrictions).
- **Bateria [F].** O fornecedor admite consumo extra por localização frequente, monitoramento contínuo e espelhamento ao vivo (https://parental-control.flashget.com/does-parental-control-app-drain-device-battery).
- **Co-parentalidade [F].** Não é possível ter dois responsáveis logados ao mesmo tempo (https://parental-control.flashget.com/general-faqs).

### 4.2 Reclamações (fontes de terceiros; amostra pequena)
- **Acessibilidade.** Relatos de que a Acessibilidade "keeps switching off / not working" (review no AppBrain, via busca). O próprio fornecedor tem um artigo dedicado ao problema (https://parental-control.flashget.com/what-to-do-if-flashget-kids-accessibility-permission-is-not-working).
- **Microfone, lentidão e suporte.** Microfone ou One-way Audio não funcionam, o app é lento e o suporte é fraco (reviews via chrome-stats e App Store, via busca).
- **Bateria.** Um parent review com nota 3/5 relata alto consumo de bateria no aparelho da criança. A citação foi publicada pelo próprio fornecedor (https://parental-control.flashget.com/find-my-kids-review, via busca).
- **Notas gerais.** O Trustpilot dá TrustScore 3/5 (média de 2,8 na versão italiana), e há uma reclamação de privacidade sobre fotos e dados da criança, contestada pela empresa (https://ca.trustpilot.com/review/parental-control.flashget.com, https://it.trustpilot.com/review/parental-control.flashget.com). O FlashGet Kidsafe tem 2,2/5 na App Store.
- **Desconexões.** O FAQ dedica uma seção a "fail to connect remotely" (https://parental-control.flashget.com/troubleshooting-faqs). Não achamos um volume quantificado de reclamações de desconexão (**não verificado**).

### 4.3 Restrições de política do Google Play (relevantes para nós)
- **Stalkerware e Monitoring apps.** A política exige:
  - prominent disclosure e consentimento;
  - **notificação persistente** enquanto o app roda;
  - ícone único e identificável;
  - proibição de se apresentar como espionagem ou de **ocultar o rastreamento**;
  - declaração na descrição da loja;
  - flag `<meta-data android:name="android.app.IsMonitoringTool" android:value="child_monitoring"/>` no manifesto.

  O Play Protect avisa que há um app de monitoramento no aparelho (https://support.google.com/googleplay/android-developer/answer/10065487, https://support.google.com/googleplay/android-developer/answer/12955211). **O "Hide Icon" do FlashGet é incompatível com essa política** [I].
- **Accessibility API.** Apps de monitoramento são citados explicitamente como *não* sendo accessibility tools. Sem `isAccessibilityTool`, é preciso uma prominent disclosure **separada** de outras divulgações e uma declaração no Play Console. Também são vedados usos que iniciem ações autonomamente (https://support.google.com/googleplay/android-developer/answer/10964491, https://support.google.com/googleplay/android-developer/answer/13986130). Um espelho não oficial alega uma elegibilidade temporária para apps de controle parental (**não verificado em fonte oficial**).
- **Outras permissões restritas que exigem declaração ou formulário** [conhecimento geral de política, confirmar no Play Console]:
  - `QUERY_ALL_PACKAGES`;
  - `ACCESS_BACKGROUND_LOCATION`;
  - SMS e Call Log (permitidos apenas a apps de função padrão ou exceções listadas);
  - tipos de foreground service no Android 14+ (`camera`, `microphone`, `location`, `mediaProjection`), com justificativa.
- **Sideload no Android 13+.** O app cai em "Restricted settings" para Acessibilidade e Notification Listener, o que piora o onboarding (o fornecedor confirma, veja o item 1.6).
- **Otimizadores de bateria das OEMs.** Xiaomi, Samsung, Huawei e outras matam serviços ou revogam permissões. O fornecedor publica guias por fabricante (https://parental-control.flashget.com/help/troubleshooting/troubleshooting-on-android/page/3, via busca). [I] As mitigações são pedir `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` (sujeito à política do Play), usar um FGS com notificação persistente e montar guias por OEM.

---

## 5. Matriz de funcionalidades

Legenda da classificação: **Viável** | **Parcialmente viável** | **Dependente de autorização** (consentimento do usuário, entitlement da Apple ou declaração do Play) | **Necessita de prova de conceito** | **Inviável** | **Restrita por requisitos legais ou de privacidade** (não implementar como no concorrente).
Coluna Windows: proposta do nosso agente Windows, alinhada ao `backend/src/policy.ts`, que identifica apps pelo nome do `.exe`. São inferências de engenharia, não fatos sobre o FlashGet.

| Funcionalidade | Android | iOS | Windows (nosso plano) | Classificação |
|---|---|---|---|---|
| Pareamento por código curto e conta do responsável | Código + onboarding guiado de permissões | Código + FamilyControls `.child`/`.individual` | Código no instalador do agente (serviço) | Viável |
| Localização em tempo real e histórico | Fused Location + FGS `location` + `ACCESS_BACKGROUND_LOCATION` | Core Location "Always" | `Windows.Devices.Geolocation` (precisão ruim em desktop) | Dependente de autorização |
| Geocerca com alertas | GeofencingClient ou avaliação no servidor | Region monitoring (máx. 20 regiões) | Pouco útil em PC; avaliação no servidor | Parcialmente viável |
| Tempo de uso por app e relatório diário | `UsageStatsManager` (Usage access) | `DeviceActivityReport`, que só exibe on-device | Janela em foreground (`SetWinEventHook`/`GetForegroundWindow`) + processos | Viável (iOS: parcialmente viável) |
| Limite diário, agendas (sono/estudo) e bloqueio imediato | Accessibility + overlay, ou Device Owner [PoC] | `DeviceActivity` + `ManagedSettings` shields | Serviço encerra/bloqueia o `.exe` + tela de bloqueio | Dependente de autorização (entitlement Family Controls / declaração Accessibility) |
| Bloqueio de apps e categorias, com pedido de liberação | Accessibility + overlay | `ManagedSettingsStore.application/.shield` (tokens) | Lista de `.exe` bloqueados; AppLocker/WDAC em edições Pro [PoC] | Viável |
| Lista de apps instalados | `QUERY_ALL_PACKAGES` (declaração no Play) | Não há lista; só tokens do picker | Registro Uninstall + pacotes MSIX | Parcialmente viável |
| Filtro web (categorias, lista negra, SafeSearch) | `VpnService` local com DNS (sem MITM) ou Private DNS | `ManagedSettings.webContent` / NEFilter (requer supervisão) | Filtro DNS local/WFP + política de navegador (SafeSearch forçado) | Necessita de prova de conceito |
| Histórico de navegação completo (URLs) | Accessibility lendo a barra de endereço | Indisponível | Extensão de navegador gerenciada (ciente) | Restrita por requisitos legais ou de privacidade: preferir só domínios bloqueados e categorias agregadas |
| Bateria e status do aparelho (online, permissões ativas) | `BatteryManager` + heartbeat | Bateria do próprio app; heartbeat limitado | WMI/`GetSystemPowerStatus` + heartbeat | Viável |
| Alerta de "permissão desativada" ou adulteração | Checagem periódica + alerta ao responsável | `AuthorizationCenter` status | Watchdog de serviço + alerta | Viável |
| SOS / botão de pânico iniciado pela criança | Botão no app + localização | Botão no app + localização | Atalho/bandeja | Viável |
| "Tocar o celular" / encontrar aparelho | FGS + `AudioManager` (comando remoto visível) | Sem API para tocar em segundo plano; só notificação crítica (entitlement) | Pouco relevante | Parcialmente viável |
| Espelhamento de tela ao vivo | `MediaProjection` com consentimento por sessão (Android 14+) | ReplayKit broadcast iniciado pela criança | `Windows.Graphics.Capture` (borda amarela visível) | Restrita por requisitos legais ou de privacidade: só com sessão solicitada e aceita pela criança, com indicador visível. Nunca consentimento automatizado via Accessibility |
| Capturas de tela periódicas (Snapshot) | Idem | Inviável sem ação do usuário | Idem | Restrita por requisitos legais ou de privacidade: não implementar captura silenciosa |
| Câmera remota (vídeo/foto) | Camera2 + FGS `camera` | Inviável (sem API) | Media Foundation (LED/indicador) | Restrita por requisitos legais ou de privacidade: não implementar. Alternativa: videochamada iniciada e aceita pela criança |
| Escuta ambiente / gravação (One-way Audio) | `RECORD_AUDIO` + FGS `microphone` | Inviável fora do ReplayKit | WASAPI | Restrita por requisitos legais ou de privacidade: não implementar. Alternativa: chamada de voz bidirecional aceita pela criança ou SOS com áudio iniciado pela criança |
| Espelhamento de notificações de terceiros (chats/SMS) | `NotificationListenerService` | Inviável | `UserNotificationListener` | Restrita por requisitos legais ou de privacidade (interceptação de mensagens): não implementar. Alternativa: só contagem de notificações por app, sem conteúdo |
| Detecção de palavras-chave em mensagens e telas | Accessibility lendo texto de outros apps | Inviável | Hooks de UI Automation | Restrita por requisitos legais ou de privacidade (equivale a keylogging/interceptação): não implementar. Alternativa: classificação de domínios e filtro de categorias |
| Registro de chamadas, contatos e SMS | `READ_CALL_LOG`/`READ_SMS` (restritas no Play) | Inviável | N/A | Restrita por requisitos legais ou de privacidade: não implementar |
| Ocultar ícone / app invisível | Possível tecnicamente, mas viola a política de stalkerware do Play | Inviável | Serviço sem UI | Restrita por requisitos legais ou de privacidade: não implementar. Manter ícone, notificação persistente e indicador na bandeja |
| Proteção contra desinstalação | Device Admin/Owner (Device Owner exige provisionamento) [PoC] | `denyAppRemoval` (ManagedSettings) | Serviço protegido + senha do responsável para desinstalar | Necessita de prova de conceito |
| Funcionamento offline das regras | Política em cache local (já previsto em `policy.ts`) | Shields persistem no sistema | Cache local | Viável |
| Supervisão iOS via MDM/USB (Full Mode) | N/A | Supervisão + MDM próprio | N/A | Inviável no MVP (custo operacional de MDM e possível wipe; Apple Configurator) |
| Resiliência a otimizadores de bateria das OEMs | FGS + isenção de otimização + guias por OEM | N/A (o sistema gerencia) | N/A | Necessita de prova de conceito |

**Princípios recomendados (contraponto ao FlashGet):**
1. **Transparência.** Ícone visível, notificação persistente, tela "O que meu responsável vê" no app da criança e flag `IsMonitoringTool=child_monitoring`.
2. **Distribuição pela Play Store.** Não pedir para desligar a rede para driblar o Play Protect, como o FlashGet orienta.
3. **Minimização de dados.** Coletar só métricas agregadas (tempo, domínios bloqueados), sem conteúdo de mensagens, telas ou áudio.
4. **Recursos sensíveis com ação explícita da criança.** Sessão de tela, chamada ou SOS sempre iniciados ou aceitos pela criança, com indicador visível.
5. **iOS.** Pedir cedo o entitlement Family Controls (Distribution) para o app e todas as extensões, porque o prazo é imprevisível.
6. **Legal.** Avaliar ECA (art. 17, direito à privacidade), LGPD (art. 14, dados de crianças, com consentimento específico de um dos pais e melhor interesse) e os riscos de captação ambiental (áudio e vídeo) sem conhecimento do monitorado. O enquadramento jurídico exato depende de parecer jurídico (não verificado aqui).
