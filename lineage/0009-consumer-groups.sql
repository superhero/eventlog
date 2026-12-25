-- event: table created
-- name: consumer_groups
-- A subscription: a group, and ltree patterns (lquery) for the aggregate, the event and
-- the version, such as `2.*` for each 2.x version (RFC 0039). A pattern is stored in its canonical text, so one spelling is one subscription
-- (RFC 0038). The key is text, because lquery has no btree operator class. Each pattern is
-- also stored as an lquery, so a match does not parse it again for each row (RFC 0038, audit
-- B3). The stored value is computed after the normalize trigger. A blank pattern gives NULL,
-- not a syntax error, so its constraint names the problem.
-- The recovery mode and limit tell what a closed connection does with the work of this
-- subscription (RFC 0057). The projection gives each row the values of the event body. The
-- append writes the build settings recovery.default_mode and recovery.default_limit into a body
-- that does not give them (RFC 0058). The defaults of the columns are not a setting: only a
-- direct insert by a test or a benchmark uses them, never an event.
CREATE TABLE consumer_groups
(
  consumer_group_name TEXT NOT NULL,
  aggregate_pattern TEXT NOT NULL,
  event_pattern TEXT NOT NULL,
  version_pattern TEXT NOT NULL,
  recovery_mode TEXT NOT NULL DEFAULT 'ACK_RECOVERY',
  recovery_limit INTEGER NOT NULL DEFAULT 3,
  aggregate_lquery lquery GENERATED ALWAYS AS (NULLIF (aggregate_pattern, '')::lquery) STORED,
  event_lquery lquery GENERATED ALWAYS AS (NULLIF (event_pattern, '')::lquery) STORED,
  version_lquery lquery GENERATED ALWAYS AS (NULLIF (version_pattern, '')::lquery) STORED,
  CONSTRAINT consumer_groups_consumer_group_name_not_empty CHECK (consumer_group_name <> ''),
  CONSTRAINT consumer_groups_aggregate_pattern_not_empty CHECK (aggregate_pattern <> ''),
  CONSTRAINT consumer_groups_event_pattern_not_empty CHECK (event_pattern <> ''),
  CONSTRAINT consumer_groups_version_pattern_not_empty CHECK (version_pattern <> ''),
  -- A version is two labels, so a pattern of one label, such as `2`, matches no version.
  CONSTRAINT consumer_groups_version_pattern_major_minor CHECK (version_pattern = '*' OR pg_catalog.strpos(version_pattern, '.') > 0),
  CONSTRAINT consumer_groups_recovery_mode_known CHECK (recovery_mode IN ('NO_RECOVERY', 'ACK_RECOVERY', 'DLQ_RECOVERY')),
  CONSTRAINT consumer_groups_recovery_limit_range CHECK (recovery_limit BETWEEN 1 AND 1000),
  PRIMARY KEY (consumer_group_name, aggregate_pattern, event_pattern, version_pattern)
);
