-- Live media stability: interruptions with a reconnection grace period, end categories and a per-session event log.
ALTER TABLE media_sessions DROP CONSTRAINT IF EXISTS media_sessions_status_check;
ALTER TABLE media_sessions ADD CONSTRAINT media_sessions_status_check
  CHECK (status IN ('requested','accepted','active','interrupted','declined','ended','failed','expired'));

ALTER TABLE media_sessions
  ADD COLUMN live_at            timestamptz,           -- first time media actually flowed (device reported peer connected)
  ADD COLUMN end_category       text,                  -- voluntary | network | system | policy | error | other
  ADD COLUMN interruptions      int NOT NULL DEFAULT 0,
  ADD COLUMN interrupted_ms     bigint NOT NULL DEFAULT 0,
  ADD COLUMN interrupted_at     timestamptz,           -- set while status = 'interrupted'
  ADD COLUMN interruption_cause text,
  ADD COLUMN live_state         jsonb NOT NULL DEFAULT '{}'::jsonb; -- last state reported by device (peer, capture, signaling)

-- Timeline of each session: request, accept, live, interrupted, resumed, end, post-mortem.
-- Retention: deleted together with the session (ON DELETE CASCADE; sessions are kept 90 days, see maintenance.ts).
CREATE TABLE media_session_events (
  id          bigserial PRIMARY KEY,
  session_id  uuid NOT NULL REFERENCES media_sessions(id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  type        text NOT NULL,
  source      text NOT NULL,      -- viewer | device | server
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX media_session_events_session_idx ON media_session_events (session_id, id);
