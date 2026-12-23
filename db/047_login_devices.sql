BEGIN;

-- Lets people recognise their signed-in devices and sign out the ones they no longer use.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS user_agent text NOT NULL DEFAULT '';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

-- The session (hashed token) a push subscription was last seen with, so signing a device out also stops its
-- notifications. NULL means the device has not opened the app since this column was added.
ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS session_token text;
CREATE INDEX IF NOT EXISTS push_sub_session ON push_subscriptions(session_token) WHERE session_token IS NOT NULL;

INSERT INTO schema_migrations(version) VALUES(47) ON CONFLICT DO NOTHING;

COMMIT;
