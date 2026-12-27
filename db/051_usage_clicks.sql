BEGIN;

-- Daily click totals per feature. No user, session, calendar or address is stored.
-- browsers counts how many browsers used the feature that day, as reported by the browsers themselves.
CREATE TABLE IF NOT EXISTS usage_clicks (
 day date NOT NULL,
 feature text NOT NULL CHECK(length(feature) BETWEEN 1 AND 40),
 device text NOT NULL CHECK(device IN ('mobile','desktop')),
 clicks bigint NOT NULL DEFAULT 0,
 browsers integer NOT NULL DEFAULT 0,
 PRIMARY KEY(day,feature,device)
);

INSERT INTO schema_migrations(version) VALUES(51) ON CONFLICT DO NOTHING;

COMMIT;
