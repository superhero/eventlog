-- event: index created
-- name: consumers_draining
-- The draining consumers of a group, which the closed-connection check reads with the online
-- ones. Few consumers drain, so the index stays small (RFC 0036, DL3).
CREATE INDEX consumers_draining ON consumers (consumer_group_name, consumer_id)
WHERE
  consumer_draining;
