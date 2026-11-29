# Protocolo (v1)

Base: `https://<servidor>`. JSON. Erros: `{ "error": "<código>" }` com status HTTP.

## Autenticação
- Responsável: `Authorization: Bearer <JWT>` (HS256, 15 min, `aud=parental-platform:guardian`). Renovação: `POST /v1/auth/refresh {refreshToken}` — rotação a cada uso; reutilizar um refresh antigo revoga a sessão inteira.
- Dispositivo: `Authorization: Bearer <deviceToken>` (opaco, base64url 43 chars). Revogável pelo responsável.
- WebSocket: `GET /v1/ws` com o mesmo header `Authorization` no upgrade.

## Responsável
| Método | Caminho | Descrição |
|---|---|---|
| POST | /v1/auth/register · /login · /refresh · /logout | sessão |
| GET/DELETE | /v1/me · /v1/me/sessions[/:id] | conta, sessões, exclusão LGPD (`DELETE /v1/me {password}`) |
| GET/POST/DELETE | /v1/families/:fid/children[/:cid] | perfis |
| POST | /v1/families/:fid/children/:cid/pairing-codes | → `{code, expiresAt, qr}` |
| GET/DELETE | /v1/families/:fid/devices[/:did] | lista com `online`, bateria, permissões · revogar |
| GET/PUT | /v1/families/:fid/children/:cid/policy | `{version, rules}` · `{rules, baseVersion?}` |
| POST/GET | /v1/families/:fid/devices/:did/commands[/:id] | `ping, locate, ring, message{text}, lock_now, unlock, sync_policy` |
| GET | /v1/families/:fid/devices/:did/usage?day=YYYY-MM-DD | uso agregado |
| GET | /v1/families/:fid/devices/:did/locations?since=&limit= | histórico |
| GET/POST/DELETE | /v1/families/:fid/children/:cid/geofences[/:id] | cercas |
| GET/POST | /v1/families/:fid/alerts · /:id/read · /:id/decision `{approve, minutes?}` | alertas |
| GET | /v1/families/:fid/audit | auditoria |

## Dispositivo
| Método | Caminho | Corpo |
|---|---|---|
| POST | /v1/pair/claim | `{code, platform: android\|ios\|windows, name, model?, osVersion?, appVersion?}` → `{deviceId, deviceToken, childName, policy}` |
| GET | /v1/device/me · /v1/device/policy | |
| POST | /v1/device/status | `{batteryLevel?, charging?, network?, permissions?: {nome: bool}, policyVersion?, appVersion?, osVersion?}` |
| POST | /v1/device/usage | `{day, apps:[{appId, label?, seconds}]}` — totais cumulativos do dia |
| POST | /v1/device/locations | `{fixes:[{lat, lng, accuracy?, recordedAt}]}` — recusado se a localização não estiver ativada na política |
| POST | /v1/device/alerts | `{type: sos\|time_request\|tamper\|permission_lost\|blocked_attempt\|low_battery, payload}` |
| POST | /v1/device/commands/:id/result | `{status: done\|failed, result}` |
| PUT | /v1/device/push-token | `{token}` (reservado para FCM/APNs) |

## Mensagens WebSocket
Servidor → dispositivo: `hello{policy}`, `policy{policy}`, `command{command:{id,type,payload}}`, `time_request_decision`, `revoked`, `pong`.
Dispositivo → servidor: `ping`, `ack{commandId}`.
Servidor → responsável: `hello`, `event{event:{kind,…}}` com `kind` ∈ `device_paired, device_online, device_offline, device_status, device_revoked, policy_updated, command_result, usage_updated, location, alert`.

## Laboratório: admin, mídia, arquivos, logs
| Método | Caminho | Notas |
|---|---|---|
| POST | /v1/ws-ticket | ticket de uso único (60 s) para WebSocket no navegador: `wss://…/v1/ws?ticket=` |
| GET | /v1/admin/overview · families · devices · logs · media-sessions · files/health · grants · audit · admins | requer permissão de admin |
| POST | /v1/admin/families `{familyName, guardianEmail, guardianName, guardianPassword}` · /families/:fid/guardians | `families.write` |
| POST | /v1/admin/families/:fid/access `{reason, minutes, scopes[]}` | grant temporário (`family.access`) |
| DELETE | /v1/admin/grants/:id · /v1/families/:fid/admin-access/:id | revogação (admin / família) |
| POST/PUT | /v1/admin/users/:uid/disabled · /v1/admin/admins · /v1/admin/admins/:uid/permissions | |
| GET | /v1/rtc/config | iceServers (STUN + TURN temporário) |
| POST | /v1/families/:fid/devices/:did/media-sessions `{kind: camera\|microphone\|screen, options{facing,withAudio,maxWidth,fps}}` | 409 `device_offline` / `device_busy` |
| GET/POST | /v1/families/:fid/media-sessions · /:id/end · /:id/stats | lista inclui `liveAt, endCategory, endLabel, interruptions, interruptedMs, interruptionCause, liveState` |
| GET | /v1/families/:fid/devices/:did/media-sessions/live | sessão viva do dispositivo (`requestedByMe`, `iceServers` só para quem pediu) — usado para reanexar após recarregar |
| GET | /v1/families/:fid/media-sessions/:id/events · /v1/admin/media-sessions/:id/events | linha do tempo: requested, accepted, live, interrupted, interruption_cause, resumed, device_resumed, ended, post_mortem |
| POST | /v1/device/media-sessions/:id/stats | métricas do encoder + bateria |
| POST | /v1/device/files?name=&mime=&category=&note= (corpo octet-stream) · GET/DELETE /v1/device/files[/:id] | |
| GET/DELETE | /v1/families/:fid/files[?q=&category=&deviceId=] · /:id/content · /:id/access-log · DELETE /:id | escopo `files` |
| POST | /v1/families/:fid/devices/:did/file-requests `{message, category?}` | vira comando `file_request` |
| POST | /v1/device/logs `{entries:[{level,tag,message,time}]}` · GET /v1/families/:fid/devices/:did/logs | |

WebSocket da mídia:
- Servidor → dispositivo: `media_request{session:{…, reconnectGraceSeconds}}`, `signal{sessionId,data}`, `media_end{sessionId,reason}`, `media_resumed{sessionId,iceServers}`.
- Dispositivo → servidor: `media_accept{sessionId,battery}`, `media_decline`, `media_end{reason,battery,error?,postMortem?}`, `media_state{sessionId,state: connecting|live|reconnecting|capture_paused, cause?, detail?}`, `media_resume{sessionId}`, `signal`.
- Navegador → servidor: `signal{sessionId,data}`.
- Servidor → navegador: `media{sessionId,status,cause?,causeLabel?,graceSeconds?,resumed?,reason?,label?,category?,endedBy?,postMortem?}`, `media_state{sessionId,state,cause}`, `signal`, `media_stats`. A família também recebe `event{kind:'media_session',…}` e, quando a sessão para sem ser pelo responsável, um alerta `media_stopped`.

Estados da sessão: `requested → accepted → active ⇄ interrupted → ended | failed` (e `declined`, `expired`). `active` só quando o dispositivo informa `media_state: live` (mídia fluindo de verdade). `interrupted` tem causas simultâneas (canal do dispositivo, canal do responsável, mídia/captura); a sessão volta a `active` quando todas somem, ou termina quando passa `MEDIA_RECONNECT_GRACE_SECONDS` (padrão 60). As mensagens de cada socket são processadas em ordem.

Motivos de encerramento e categorias: `backend/src/mediaReasons.ts` (fonte única). Categorias: `voluntary`, `network`, `system`, `policy`, `error`, `other`. Um código pode ter detalhe após `:` (ex.: `process_killed:low_memory`).

Reconexão (o navegador é sempre quem faz a offer): toda SDP e todo candidato levam `gen`. Mesmo `gen` = renegociação/ICE restart na mesma PeerConnection. `gen` novo = o dispositivo descarta só a PeerConnection e cria outra, **sem parar a captura** (o consentimento continua valendo). Mensagens de outro `gen` são ignoradas. O dispositivo pode pedir `{requestIceRestart:true}` ao trocar de rede.

Controle de câmera (dentro de `signal.data`): navegador → dispositivo `{control:{action:'switch_camera', facing?:'front'|'back'}}`; dispositivo → navegador `{controlResult:{action, ok, facing, available[], error?}}`. Esse resultado também é enviado logo após a answer, com `action:'camera_state'`.

Novos comandos: `self_test`, `upload_logs`, `file_request`.

## Regras (policy)
Fonte da verdade: `backend/src/policy.ts`. Exemplos: `docs/contract/policy-examples.json`. IDs de app: pacote Android, `.exe` em minúsculas no Windows; no iOS os apps são escolhidos no aparelho (tokens opacos).
