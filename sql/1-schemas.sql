-- The schema of the validators, which the contract projection creates. The administrator
-- creates it, because the owner has no CREATE on the database. The owner owns it, as each
-- other object of the system (RFC 0049). A new schema gives PUBLIC no access.
CREATE SCHEMA contract_validator_functions AUTHORIZATION owner_log;

-- The schema of the partitions of the projection aggregates, one for each aggregate, which
-- the contract projection creates (RFC 0055). The administrator creates it for the same
-- reason, and the owner owns it.
CREATE SCHEMA aggregate_partitions AUTHORIZATION owner_log;

GRANT USAGE, CREATE ON SCHEMA public TO owner_log;
