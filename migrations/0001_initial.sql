CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  active_snapshot TEXT
);

CREATE TABLE sync_runs (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'completed', 'failed')),
  pending TEXT NOT NULL,
  seen TEXT NOT NULL DEFAULT '[]',
  step INTEGER NOT NULL DEFAULT 0,
  pages INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  reason TEXT
);
CREATE UNIQUE INDEX one_active_sync_per_source ON sync_runs(source) WHERE state = 'running';

CREATE TABLE passages (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  page_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  version TEXT NOT NULL,
  title TEXT NOT NULL,
  heading TEXT NOT NULL,
  url TEXT NOT NULL,
  body TEXT NOT NULL,
  digest TEXT NOT NULL,
  UNIQUE(source, snapshot, page_id, block_id, part)
);
CREATE INDEX passage_snapshot ON passages(source, snapshot);

CREATE VIRTUAL TABLE passage_fts USING fts5(
  title, heading, body, content='passages', content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER passages_insert AFTER INSERT ON passages BEGIN
  INSERT INTO passage_fts(rowid,title,heading,body) VALUES(new.rowid,new.title,new.heading,new.body);
END;
CREATE TRIGGER passages_delete AFTER DELETE ON passages BEGIN
  INSERT INTO passage_fts(passage_fts,rowid,title,heading,body)
    VALUES('delete',old.rowid,old.title,old.heading,old.body);
END;

CREATE TABLE inference_budget (
  day TEXT PRIMARY KEY,
  interactive INTEGER NOT NULL DEFAULT 0,
  evaluation INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE retrieval_configs (
  id TEXT PRIMARY KEY,
  config TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
INSERT INTO retrieval_configs VALUES (
  'baseline', '{"title":4,"heading":2,"depth":5,"expand":false}', 0
);

CREATE TABLE retrieval_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  active TEXT NOT NULL,
  previous TEXT,
  automatic INTEGER NOT NULL DEFAULT 1
);
INSERT INTO retrieval_state(singleton,active) VALUES (1,'baseline');

CREATE TABLE evaluations (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  dataset TEXT,
  baseline TEXT,
  summary TEXT
);
CREATE UNIQUE INDEX one_running_evaluation ON evaluations(status) WHERE status = 'running';
