-- event: table created
-- name: consumer_group_limits
-- The backpressure limits of a consumer group (RFC 0069): how much unfinished work each consumer,
-- and the whole group, can hold. Unconfirmed work is assigned and not confirmed, ongoing work is
-- confirmed and not finished, and unfinished work is both. SQL NULL is no limit. Each consumer
-- always has a limit of unconfirmed work, and it is 1 when no event sets it (RFC 0023).
-- The row holds only the limits. The work is counted from the queue under the group lock, so each
-- end of an attempt frees its slot one time. A group without a row has only the limit of one
-- unconfirmed event for each consumer.
CREATE TABLE consumer_group_limits
(
  consumer_group_name TEXT NOT NULL,
  limit_consumer_unconfirmed INTEGER NOT NULL DEFAULT 1,
  limit_consumer_ongoing INTEGER,
  limit_consumer_unfinished INTEGER,
  limit_group_unconfirmed INTEGER,
  limit_group_ongoing INTEGER,
  limit_group_unfinished INTEGER,
  CONSTRAINT consumer_group_limits_consumer_group_name_not_empty CHECK (consumer_group_name <> ''),
  CONSTRAINT consumer_group_limits_positive CHECK (LEAST (limit_consumer_unconfirmed, limit_consumer_ongoing, limit_consumer_unfinished, limit_group_unconfirmed, limit_group_ongoing, limit_group_unfinished) > 0),
  PRIMARY KEY (consumer_group_name)
);
