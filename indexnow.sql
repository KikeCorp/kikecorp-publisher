CREATE TABLE IF NOT EXISTS indexnow_state (
 id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL DEFAULT '{}',
 owner TEXT, expires INTEGER DEFAULT 0, last_check INTEGER, error TEXT
);
INSERT OR IGNORE INTO indexnow_state(id) VALUES(1);
CREATE TABLE IF NOT EXISTS indexnow_events (
 id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, deployment TEXT NOT NULL,
 url TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL,
 http INTEGER, attempts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_indexnow_events_ts ON indexnow_events(ts);
