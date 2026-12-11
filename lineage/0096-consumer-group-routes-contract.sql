-- event: index created
-- name: consumer_group_routes_contract
-- The groups of one contract, for each publication and for the cascade when the contract is
-- removed.
CREATE INDEX consumer_group_routes_contract ON consumer_group_routes (aggregate, event, version);
