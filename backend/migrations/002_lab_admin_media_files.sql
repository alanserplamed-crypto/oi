-- Lab phase: admin roles + audited family access grants, device technical logs,
-- WebRTC media sessions (camera / microphone / screen) and authorised file sharing.

-- Platform role. 'user' = guardian account. 'admin'/'superadmin' = company staff.
ALTER TABLE users ADD COLUMN role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin','superadmin'));
-- Configurable admin permissions (superadmin implicitly has all). See src/lib/permissions.ts.
ALTER TABLE users ADD COLUMN admin_permissions text[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN disabled_at timestamptz;

-- Temporary, identified, revocable admin access to one family's panel.
CREATE TABLE admin_access_grants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  reason      text NOT NULL,
  scopes      text[] NOT NULL,           -- read, control, media, files
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  revoked_by  uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX admin_access_grants_active_idx ON admin_access_grants (admin_id, family_id) WHERE revoked_at IS NULL;

-- Lab families are flagged so admins only reach families enrolled in the test programme.
ALTER TABLE families ADD COLUMN test_program boolean NOT NULL DEFAULT true;

-- Short-lived single-use tickets for browser WebSocket auth (browsers can't set headers on WS).
CREATE TABLE ws_tickets (
  ticket_hash bytea PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chain_id    uuid NOT NULL,
  expires_at  timestamptz NOT NULL
);

-- Technical logs pushed by devices (bounded, short retention). No personal content.
CREATE TABLE device_logs (
  id          bigserial PRIMARY KEY,
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  level       text NOT NULL CHECK (level IN ('debug','info','warn','error')),
  tag         text NOT NULL,
  message     text NOT NULL,
  device_time timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_logs_device_time_idx ON device_logs (device_id, id DESC);
CREATE INDEX device_logs_errors_idx ON device_logs (created_at DESC) WHERE level = 'error';

-- Live media sessions. Always require on-device acceptance and a visible indicator.
CREATE TABLE media_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  device_id     uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('camera','microphone','screen')),
  options       jsonb NOT NULL DEFAULT '{}'::jsonb,
  requested_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  via_grant     uuid REFERENCES admin_access_grants(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','accepted','active','declined','ended','failed','expired')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  accepted_at   timestamptz,
  ended_at      timestamptz,
  end_reason    text,
  ended_by      text,          -- viewer | device | server
  battery_start int,
  battery_end   int,
  stats         jsonb NOT NULL DEFAULT '{}'::jsonb,   -- last diagnostic summary (viewer + device)
  error         text
);
CREATE INDEX media_sessions_device_idx ON media_sessions (device_id, created_at DESC);

-- Files explicitly shared by the supervised user through the OS picker. Encrypted at rest.
CREATE TABLE shared_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id    uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  device_id    uuid REFERENCES devices(id) ON DELETE SET NULL,
  child_id     uuid NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
  name         text NOT NULL,
  mime         text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  category     text NOT NULL CHECK (category IN ('photo','video','document','audio','other')),
  note         text,
  sha256       bytea NOT NULL,
  storage_key  text NOT NULL,
  key_wrapped  bytea NOT NULL,   -- per-file AES-256 key wrapped with FILES_MASTER_KEY (AES-GCM)
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  revoked_by   text            -- device | guardian | admin
);
CREATE INDEX shared_files_family_idx ON shared_files (family_id, created_at DESC) WHERE revoked_at IS NULL;

CREATE TABLE file_access_log (
  id         bigserial PRIMARY KEY,
  file_id    uuid NOT NULL REFERENCES shared_files(id) ON DELETE CASCADE,
  family_id  uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  actor_type text NOT NULL CHECK (actor_type IN ('user','admin','device')),
  actor_id   uuid,
  action     text NOT NULL,     -- upload, view, download, revoke, delete
  ip         inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX file_access_log_file_idx ON file_access_log (file_id, created_at DESC);

ALTER TABLE audit_log DROP CONSTRAINT audit_log_actor_type_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_actor_type_check CHECK (actor_type IN ('user','admin','device','system'));
ALTER TABLE audit_log ADD COLUMN via_grant uuid;
