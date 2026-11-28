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

## Pendente / riscos conhecidos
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
