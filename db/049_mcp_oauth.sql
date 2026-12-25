BEGIN;

-- Apps that registered themselves (RFC 7591). Apps identified by a metadata URL are not stored.
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
 id text PRIMARY KEY,
 name text NOT NULL,
 redirect_uris jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 approved_at timestamptz
);

-- A connection approved in the browser is an mcp_tokens row without a token of its own; its short-lived
-- tokens live in mcp_oauth_tokens.
ALTER TABLE mcp_tokens ALTER COLUMN token_hash DROP NOT NULL;
ALTER TABLE mcp_tokens ADD COLUMN IF NOT EXISTS client_id text;
ALTER TABLE mcp_tokens DROP CONSTRAINT IF EXISTS mcp_tokens_kind;
ALTER TABLE mcp_tokens ADD CONSTRAINT mcp_tokens_kind CHECK((token_hash IS NULL) <> (client_id IS NULL));

CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
 code_hash text PRIMARY KEY,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 client_id text NOT NULL,
 client_name text NOT NULL,
 can_write boolean NOT NULL,
 redirect_uri text NOT NULL,
 code_challenge text NOT NULL,
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 connection_id text REFERENCES mcp_tokens(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mcp_oauth_codes_expiry ON mcp_oauth_codes(expires_at);

CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
 token_hash text PRIMARY KEY,
 connection_id text NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('access','refresh')),
 expires_at timestamptz NOT NULL,
 used_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_connection ON mcp_oauth_tokens(connection_id);

INSERT INTO schema_migrations(version) VALUES(49) ON CONFLICT DO NOTHING;

COMMIT;
