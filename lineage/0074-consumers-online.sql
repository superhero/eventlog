-- event: index created
-- name: consumers_online
-- Each restart of a consumer leaves its offline rows (ADR B05), so a group collects them. The
-- consumer selection and the closed-connection check read only the online rows, so they
-- do not grow with the offline ones (RFC 0027). The check also reads
-- the draining consumers, through their own index (RFC 0036, DL3).
CREATE INDEX consumers_online ON consumers (consumer_group_name, consumer_id)
WHERE
  consumer_offline IS NULL;
