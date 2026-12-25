-- The owner creates and owns each object of the system (RFC 0049).
SET ROLE owner_log;

-- The first setup is a sequence of events (ADR B04). The system contracts are appended
-- before the validation trigger exists, because no contract exists yet to validate them.
-- The first event references the contract that its own projection creates, so the
-- foreign key is checked at commit. The owner inserts them directly: the append entry point
-- is a lineage event, and the setup has no other writer, so it needs no append lock
-- (RFC 0037).
BEGIN;
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system contract.contract registered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system contract",
    "event": "contract registered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["aggregate", "event", "version", "format", "schema"],
      "properties": {
        "aggregate": {"type": "string", "minLength": 1},
        "event": {"type": "string", "minLength": 1},
        "version": {"type": "string", "pattern": "^[1-9][0-9]*\\.(0|[1-9][0-9]*)$"},
        "change": {"enum": ["major", "minor"]},
        "format": {"enum": ["json-schema", "avro"]},
        "idempotent": {"type": "boolean"},
        "schema": {}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system contract.contract removed.1.0', 'contract registered', '1.0', '{
    "aggregate": "system contract",
    "event": "contract removed",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["aggregate", "event", "version"],
      "properties": {
        "aggregate": {"type": "string", "pattern": "^\\s*[A-Za-z0-9_-]{1,255}(\\s+[A-Za-z0-9_-]{1,255})*\\s*$"},
        "event": {"type": "string", "pattern": "^\\s*[A-Za-z0-9_-]{1,255}(\\s+[A-Za-z0-9_-]{1,255})*\\s*$"},
        "version": {"type": "string", "pattern": "^[1-9][0-9]{0,8}\\.(0|[1-9][0-9]{0,8})$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer group subscription registered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer group subscription registered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name", "aggregate", "event", "version"],
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1},
        "aggregate": {"type": "string", "minLength": 1},
        "event": {"type": "string", "minLength": 1},
        "version": {"type": "string", "minLength": 1},
        "recovery_mode": {"enum": ["NO_RECOVERY", "ACK_RECOVERY", "DLQ_RECOVERY"]},
        "recovery_limit": {"type": "integer", "minimum": 1, "maximum": 1000}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer group subscription removed.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer group subscription removed",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name", "aggregate", "event", "version"],
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1},
        "aggregate": {"type": "string", "minLength": 1},
        "event": {"type": "string", "minLength": 1},
        "version": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer registered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer registered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name", "consumer_id"],
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer unregistered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer unregistered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name", "consumer_id"],
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event queued.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event queued",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "aggregate", "consumer_group_names"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "aggregate": {"type": "string", "minLength": 1},
        "consumer_group_names": {"type": "array", "items": {"type": "string", "minLength": 1}, "uniqueItems": true},
        "consumer_ids": {"type": "array", "minItems": 1, "items": {"anyOf": [{"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}, {"type": "null"}]}},
        "due_at": {"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?Z$"},
        "deadline_at": {"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?Z$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event assigned.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event assigned",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_names", "consumer_ids"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_names": {"type": "array", "minItems": 1, "uniqueItems": true, "items": {"type": "string", "minLength": 1}},
        "consumer_ids": {"type": "array", "minItems": 1, "items": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event released.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event released",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_name", "consumer_id"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event dead-lettered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event dead-lettered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_name", "consumer_id"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event recovered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event recovered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_name", "consumer_id"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.dead letter handled.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "dead letter handled",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_name"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_name": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event confirmed.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event confirmed",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_name", "consumer_id"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event finalized.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event finalized",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_name", "consumer_id"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.event expired.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "event expired",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["event_id", "consumer_group_name"],
      "properties": {
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "consumer_group_name": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer group paced.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer group paced",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name", "events", "seconds"],
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1},
        "events": {"type": "integer", "minimum": 1, "maximum": 1000},
        "seconds": {"type": "integer", "minimum": 1, "maximum": 86400}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer group unpaced.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer group unpaced",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name"],
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer group limited.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer group limited",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name"],
      "minProperties": 2,
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1},
        "consumer_unconfirmed": {"type": "integer", "minimum": 1, "maximum": 1000},
        "consumer_ongoing": {"type": "integer", "minimum": 1, "maximum": 1000},
        "consumer_unfinished": {"type": "integer", "minimum": 1, "maximum": 1000},
        "group_unconfirmed": {"type": "integer", "minimum": 1, "maximum": 1000},
        "group_ongoing": {"type": "integer", "minimum": 1, "maximum": 1000},
        "group_unfinished": {"type": "integer", "minimum": 1, "maximum": 1000}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.consumer group unlimited.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "consumer group unlimited",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["consumer_group_name"],
      "properties": {
        "consumer_group_name": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.schedule registered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "schedule registered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["schedule_name", "aggregate", "root", "event", "version", "body", "due_at", "interval_seconds"],
      "properties": {
        "schedule_name": {"type": "string", "minLength": 1},
        "aggregate": {"type": "string", "minLength": 1},
        "root": {"type": "string", "minLength": 1},
        "event": {"type": "string", "minLength": 1},
        "version": {"type": "string", "pattern": "^[1-9][0-9]*\\.(0|[1-9][0-9]*)$"},
        "body": {"type": "object"},
        "due_at": {"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?Z$"},
        "interval_seconds": {"type": "integer", "minimum": 1},
        "deadline_seconds": {"type": "integer", "minimum": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.schedule removed.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "schedule removed",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["schedule_name"],
      "properties": {
        "schedule_name": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system consumer coordination.schedule run.1.0', 'contract registered', '1.0', '{
    "aggregate": "system consumer coordination",
    "event": "schedule run",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["schedule_event_id", "event_id", "due_at"],
      "properties": {
        "schedule_event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "due_at": {"type": "string", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,6})?Z$"},
        "skipped": {"type": "boolean"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.table created.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "table created",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system connection.connection registered.1.0', 'contract registered', '1.0', '{
    "aggregate": "system connection",
    "event": "connection registered",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["pg_backend_pid", "pg_backend_start", "channel_token"],
      "properties": {
        "pg_backend_pid": {"type": "integer", "minimum": 0},
        "pg_backend_start": {"type": "string", "minLength": 1},
        "channel_token": {"type": "string", "pattern": "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system connection.connection closed.1.0', 'contract registered', '1.0', '{
    "aggregate": "system connection",
    "event": "connection closed",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["connection_id"],
      "properties": {
        "connection_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.table dropped.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "table dropped",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.index created.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "index created",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.concurrent index scheduled.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "concurrent index scheduled",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "action", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "action": {"enum": ["create", "drop"]},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.concurrent index succeeded.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "concurrent index succeeded",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "scheduled_event_id"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "scheduled_event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.concurrent index failed.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "concurrent index failed",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "scheduled_event_id", "message"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "scheduled_event_id": {"type": "string", "pattern": "^(0|[1-9][0-9]*)(\\.[0-9]*[1-9])?$"},
        "message": {"type": "string"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.job scheduled.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "job scheduled",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z][a-z0-9 _-]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.job unscheduled.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "job unscheduled",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z][a-z0-9 _-]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.index dropped.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "index dropped",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.function created.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "function created",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1},
        "granted_to": {"type": "array", "items": {"type": "string", "minLength": 1}, "uniqueItems": true}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.function dropped.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "function dropped",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.procedure created.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "procedure created",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1},
        "granted_to": {"type": "array", "items": {"type": "string", "minLength": 1}, "uniqueItems": true}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.procedure dropped.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "procedure dropped",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.trigger created.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "trigger created",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.trigger dropped.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "trigger dropped",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system derived behavior.routine replaced.1.0', 'contract registered', '1.0', '{
    "aggregate": "system derived behavior",
    "event": "routine replaced",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["name", "definition"],
      "properties": {
        "name": {"type": "string", "pattern": "^[a-z_][a-z0-9_]*$"},
        "definition": {"type": "string", "minLength": 1},
        "granted_to": {"type": "array", "items": {"type": "string", "minLength": 1}, "uniqueItems": true}
      },
      "additionalProperties": false
    }
  }'::JSONB);
INSERT INTO log (aggregate, root, event, version, event_body)
  VALUES ('system contract', 'system login.login profile saved.1.0', 'contract registered', '1.0', '{
    "aggregate": "system login",
    "event": "login profile saved",
    "schema": {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      "type": "object",
      "required": ["login", "name", "title", "email"],
      "properties": {
        "login": {"type": "string", "minLength": 1, "maxLength": 63},
        "name": {"type": "string", "maxLength": 200},
        "title": {"type": "string", "maxLength": 200},
        "email": {"type": "string", "maxLength": 320, "pattern": "^$|^[^@\\s]+@[^@\\s]+$"}
      },
      "additionalProperties": false
    }
  }'::JSONB);
COMMIT;

-- The system contracts were appended before contract_validate existed. They must
-- also match the contracts that they registered.
DO $$
DECLARE
  bootstrap RECORD;
  idempotent BOOLEAN;
BEGIN
  FOR bootstrap IN
    SELECT
      aggregate,
      event,
      version,
      event_body
    FROM
      log
    ORDER BY
      event_id
  LOOP
    CALL contract_validate (bootstrap.aggregate, bootstrap.event, bootstrap.version, bootstrap.event_body, idempotent);
  END LOOP;
END;
$$;

-- From here on, every event is validated when it is appended, the lineage too. The
-- structure replay creates this trigger at the same point (qa/replay-structure.js).
CREATE TRIGGER contract_validate
  BEFORE INSERT ON log
  FOR EACH ROW
  EXECUTE FUNCTION contract_validate_trigger ();
