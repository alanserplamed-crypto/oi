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

## Regras (policy)
Fonte da verdade: `backend/src/policy.ts`. Exemplos: `docs/contract/policy-examples.json`. IDs de app: pacote Android, `.exe` em minúsculas no Windows; no iOS os apps são escolhidos no aparelho (tokens opacos).
