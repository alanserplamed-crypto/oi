-- parental-platform: initial schema
-- Conventions: UUID PKs, timestamptz in UTC, every family-scoped row carries family_id
-- so authorization can be enforced with a single predicate.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  display_name  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email)) WHERE deleted_at IS NULL;

CREATE TABLE families (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE family_members (
  family_id  uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('owner','guardian')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (family_id, user_id)
);

-- Refresh tokens: only SHA-256 of the token is stored. Rotation on every use;
-- reuse of a rotated token revokes the whole chain (family_chain).
CREATE TABLE refresh_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,
  chain_id     uuid NOT NULL,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  rotated_at   timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_chain_idx ON refresh_tokens (chain_id);

CREATE TABLE child_profiles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  name        text NOT NULL,
  birth_year  int CHECK (birth_year BETWEEN 1990 AND 2100),
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX child_profiles_family_idx ON child_profiles (family_id);

-- Supervised devices. Credential = random 32-byte token, stored as SHA-256.
CREATE TABLE devices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id        uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  child_id         uuid NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
  platform         text NOT NULL CHECK (platform IN ('android','ios','windows')),
  name             text NOT NULL,
  model            text,
  os_version       text,
  app_version      text,
  token_hash       bytea NOT NULL UNIQUE,
  push_token       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz,
  revoked_at       timestamptz
);
CREATE INDEX devices_family_idx ON devices (family_id);
CREATE INDEX devices_child_idx ON devices (child_id);

-- Latest status snapshot per device (overwritten; history is not kept on purpose: data minimisation).
CREATE TABLE device_status (
  device_id      uuid PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  family_id      uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  battery_level  int CHECK (battery_level BETWEEN 0 AND 100),
  charging       boolean,
  network        text,
  permissions    jsonb NOT NULL DEFAULT '{}'::jsonb,
  policy_version int,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- One-time pairing codes. Only the hash of the code is stored.
CREATE TABLE pairing_codes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id    uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  child_id     uuid NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
  created_by   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash    bytea NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  used_by_device uuid REFERENCES devices(id) ON DELETE SET NULL,
  failed_attempts int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Policy (rules) per child, versioned. Devices apply the latest version locally (offline-capable).
CREATE TABLE policies (
  child_id   uuid PRIMARY KEY REFERENCES child_profiles(id) ON DELETE CASCADE,
  family_id  uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  version    int NOT NULL DEFAULT 1,
  rules      jsonb NOT NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Commands parent -> device, queued until acknowledged (store-and-forward for offline devices).
CREATE TABLE commands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  type        text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','done','failed','expired')),
  result      jsonb,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  completed_at timestamptz,
  expires_at  timestamptz NOT NULL
);
CREATE INDEX commands_device_pending_idx ON commands (device_id) WHERE status IN ('pending','delivered');

-- Aggregated app usage per day (no per-event timeline: minimisation).
CREATE TABLE app_usage_daily (
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  day         date NOT NULL,
  app_id      text NOT NULL,
  app_label   text,
  foreground_seconds int NOT NULL CHECK (foreground_seconds >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, day, app_id)
);

CREATE TABLE locations (
  id          bigserial PRIMARY KEY,
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng         double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy_m  real,
  recorded_at timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX locations_device_time_idx ON locations (device_id, recorded_at DESC);

CREATE TABLE geofences (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id  uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  child_id   uuid NOT NULL REFERENCES child_profiles(id) ON DELETE CASCADE,
  name       text NOT NULL,
  lat        double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng        double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  radius_m   int NOT NULL CHECK (radius_m BETWEEN 50 AND 50000),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Alerts / events shown to guardians (SOS, geofence, time requests, tamper, offline...).
CREATE TABLE alerts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id   uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  device_id   uuid REFERENCES devices(id) ON DELETE CASCADE,
  child_id    uuid REFERENCES child_profiles(id) ON DELETE CASCADE,
  type        text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz
);
CREATE INDEX alerts_family_time_idx ON alerts (family_id, created_at DESC);

-- Access audit log (who did what). Retained longer than telemetry.
CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  family_id   uuid,
  actor_type  text NOT NULL CHECK (actor_type IN ('user','device','system')),
  actor_id    uuid,
  action      text NOT NULL,
  target      text,
  ip          inet,
  meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_family_time_idx ON audit_log (family_id, created_at DESC);

CREATE TABLE geofence_state (
  device_id   uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  geofence_id uuid NOT NULL REFERENCES geofences(id) ON DELETE CASCADE,
  inside      boolean NOT NULL,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, geofence_id)
);

ALTER TABLE devices ADD COLUMN offline_alerted_at timestamptz;
