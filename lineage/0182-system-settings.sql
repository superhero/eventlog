-- event: table created
-- name: system_settings
-- The value of each setting that the database uses (RFC 0058). The row of a setting is its
-- last event of the aggregate "system setting". The setup appends the value of each setting
-- after the lineage, so each setting of config.schema.json of the kinds CALL, RUN and SCHEDULE
-- has a row. The value is the JSON value of the event.
CREATE TABLE system_settings
(
  setting TEXT NOT NULL,
  value JSONB NOT NULL,
  event_id NUMERIC NOT NULL,
  CONSTRAINT system_settings_setting_not_empty CHECK (setting <> ''),
  PRIMARY KEY (setting)
);
