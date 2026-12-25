BEGIN;

-- Access tokens people create so an AI app can reach their calendars over MCP. Only the hash is stored.
CREATE TABLE IF NOT EXISTS mcp_tokens (
 id text PRIMARY KEY,
 token_hash text NOT NULL UNIQUE,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 50),
 can_write boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 last_used_at timestamptz,
 expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_tokens_user ON mcp_tokens(user_id);

INSERT INTO schema_migrations(version) VALUES(48) ON CONFLICT DO NOTHING;

COMMIT;
