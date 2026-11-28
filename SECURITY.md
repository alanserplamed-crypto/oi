# Segurança e privacidade

## Implementado
- **Senhas:** Argon2id (19 MiB, t=2). Login com tempo equalizado para e-mail inexistente. Mínimo de 10 caracteres.
- **Sessões:** JWT de acesso com 15 min, refresh opaco de 32 bytes (só o SHA-256 no banco), rotação a cada uso, detecção de reutilização que revoga a cadeia, logout e revogação de sessões (`/v1/me/sessions`). O access token é checado contra a sessão revogada a cada requisição, então a revogação é imediata.
- **Dispositivos:** token opaco de 32 bytes (só o hash no banco). Revogação fecha o WebSocket (código 4001) na hora. Android guarda o token cifrado com chave AES-GCM no Android Keystore, iOS no Keychain (`ThisDeviceOnly`) e Windows com DPAPI LocalMachine numa pasta com ACL restrita a SYSTEM e Administradores.
- **Vinculação:** código de uso único, 40 bits, válido por 10 min, só o hash guardado. Gerar um novo código invalida o anterior. Rate limit de 10/min por IP. O consentimento é exibido no próprio dispositivo.
- **Autorização:** toda rota de responsável valida a participação na família (`assertFamily`) e filtra por `family_id` em todas as queries. Dispositivos só acessam dados próprios. Há testes de isolamento entre famílias.
- **Transporte:** HTTPS/WSS obrigatório nos builds de release. HTTP só no build debug do Android e em IPs de LAN no Windows, para testes. Headers do helmet (HSTS, nosniff, frame-options).
- **Abuso:** rate limit global de 300/min por IP, com limites menores em auth, vinculação, comandos e alertas. Limite de corpo de 512 KB e de mensagens WS de 64 KB. Validação zod em tudo.
- **Auditoria:** `audit_log` registra login, falhas de login, vinculação, revogação, mudança de regras, comandos, decisões e exclusões. A família consulta em `/audit`.
- **Minimização (LGPD art. 6º, III):** uso só agregado por dia, nunca linha do tempo. Localização só é aceita se o responsável ativou. Sem conteúdo de telas, mensagens ou teclas. A Acessibilidade do Android roda com `canRetrieveWindowContent=false`.
- **Retenção:** localização 30 dias, uso 90, alertas 90, auditoria 365, comandos 30 (configurável por env). O job roda a cada 6 h.
- **Exclusão:** excluir um perfil apaga em cascata dispositivos, uso, localização e regras. `DELETE /v1/me` apaga a conta e as famílias em que o usuário é o único membro.
- **Logs:** os logs do servidor ocultam `authorization`, `password` e `refreshToken`.

## Modelo de acesso (RBAC multi-tenant)
- **Tipos de conta:**
  - `user` (responsável);
  - `admin` e `superadmin` (equipe);
  - dispositivo, com token próprio.
- **Isolamento:** um responsável só acessa famílias das quais é membro. Toda query de família filtra por `family_id`. Os testes cobrem dispositivos, arquivos, sessões, logs, sinalização WebRTC e auditoria.
- **Permissões de plataforma dos admins:** `families.read`, `families.write`, `family.access` e `admins.manage`. São configuráveis por admin, e o padrão vem de `ADMIN_DEFAULT_PERMISSIONS`.
- **Acesso de admin a uma família** se dá **apenas** por *grant*:
  - exige motivo, duração máxima (`ADMIN_GRANT_MAX_MINUTES`) e escopos (`read`, `control`, `media`, `files`), limitados por `ADMIN_GRANT_ALLOWED_SCOPES`;
  - fica visível à família, que pode revogá-lo;
  - toda ação sob o grant é auditada com `via_grant`;
  - a revogação derruba a conexão em tempo real do admin.
- **Restringir antes do lançamento comercial:** ajuste `ADMIN_GRANT_ALLOWED_SCOPES` (por exemplo `read`) e as permissões dos admins. O código não muda.

## Sessões ao vivo (câmera, microfone, tela)
- Toda sessão exige **aceite na tela do dispositivo** (`MediaConsentActivity`). Isso vale também para pedidos de admin, que aparecem identificados como "equipe de testes".
- Na tela, o Android ainda exige o diálogo do sistema (MediaProjection).
- Durante a sessão ficam visíveis:
  - um serviço em primeiro plano do tipo correspondente;
  - uma notificação com "ENCERRAR";
  - o indicador de privacidade do Android.
- A sessão expira em 60 s sem aceite, tem duração máxima de `MEDIA_MAX_MINUTES` e é encerrada se o dispositivo desconectar.
- A mídia é ponto a ponto (DTLS-SRTP) ou via TURN. O servidor só retransmite a sinalização e grava metadados e métricas, nunca a mídia.

## Arquivos
- O dispositivo só envia o que a pessoa escolhe no seletor do sistema ou no menu Compartilhar. Nenhuma permissão de armazenamento é pedida.
- Em repouso: AES-256-GCM com chave aleatória por arquivo, envolvida pela `FILES_MASTER_KEY`. Em trânsito: TLS. A integridade é verificada pela tag GCM.
- Na visualização: `Content-Security-Policy: sandbox`. HTML, SVG e tipos desconhecidos nunca são renderizados inline.
- Cada upload, visualização, exclusão e revogação vai para o `file_access_log`.

## Pendente / riscos conhecidos
- O laboratório usa sessionStorage para os tokens do painel web. Avaliar cookies httpOnly e proteção CSRF antes da produção.
- Os arquivos ficam no disco do servidor. Fazer backup da `FILES_MASTER_KEY` separado dos dados.
- Falta push (FCM/APNs) e verificação de e-mail.
- Não há 2FA nem recuperação de senha. Isso exige um serviço de e-mail, que precisa de autorização.
- O hub é de instância única, sem alta disponibilidade.
- O `JWT_SECRET` é simétrico. Para rotacionar, troque a variável, o que invalida os access tokens em até 15 min.
- **Windows:**
  - A criança precisa de conta padrão. Com conta de administrador ela pode parar o serviço; nesse caso o responsável vê o dispositivo offline e recebe alerta.
  - O filtro pelo arquivo hosts pode ser contornado por navegadores com DNS-over-HTTPS.
  - O pipe local aceita qualquer usuário autenticado. A vinculação pelo pipe só é possível enquanto o PC não está vinculado.
- **Android:** a criança pode desativar permissões ou desinstalar. Isso gera alerta de permissão perdida ou de desconexão. Não usamos Device Owner.
- Base legal: tratamento de dados de menores (LGPD art. 14 e ECA). O termo e a política de privacidade precisam de parecer jurídico antes do lançamento.

## Reportar vulnerabilidades
Contato privado do mantenedor (definir). Não abra issue pública.
