-- D1 schema compatible with KikeCorp Publisher 1.0.0 Lite.
CREATE TABLE IF NOT EXISTS publication_days (
    publication_date TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'pending',
    expected_articles TEXT,
    verified_at TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS publication_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    publication_date TEXT NOT NULL,
    attempt_number INTEGER NOT NULL CHECK (attempt_number BETWEEN 1 AND 2),
    status TEXT NOT NULL DEFAULT 'reserved',
    deployment_id TEXT,
    started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TEXT,
    error_message TEXT,
    UNIQUE (publication_date, attempt_number),
    FOREIGN KEY (publication_date) REFERENCES publication_days(publication_date)
);

CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period TEXT NOT NULL,
    alert_type TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at TEXT,
    UNIQUE (period, alert_type)
);
