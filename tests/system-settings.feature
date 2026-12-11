Feature: Settings
  As an operator of eventlog
  I want to change the settings of the system in one config, at run time where possible
  So that each environment can have its own values, with an audit of each change

  The settings are the keys of config.schema.json, with their defaults in config.default.json
  (RFC 0058). A value comes from the variable EVENTLOG_<SECTION>_<NAME> first, then from the
  file config.<env>.json, .yaml or .ini in the root, then from the default. The kind of a key
  tells how its value applies. The database holds the keys of the kinds CALL, RUN and SCHEDULE
  as events of the aggregate "system setting", with one contract for each key.

  Rule: The database holds each setting of the kinds CALL, RUN and SCHEDULE

    @pgtap:system-settings
    Scenario: The setup gives each setting its value and its contract
      When the setup is done
      Then system_settings has a row for each key of the kinds CALL, RUN and SCHEDULE
      And each key has a contract of its own, with the event "<section> <name> changed"
      And the row of each key is the value of its last event, which has the key as its root

    @pgtap:system-settings
    Scenario: A login with writer_setting changes a setting, and the contract checks the value
      Given the login "qa_setting_writer" has writer_setting
      When it changes "pacer.run_length_seconds" to 30
      Then system_setting_value returns 30 for the key
      When it changes the key to 60, or to the text "30 seconds"
      Then the change fails
      When it gives the key "connection_watcher.interval_ms" in the event of the pacer
      Then the change fails

    @pgtap:system-settings
    Scenario: A change of a schedule key reschedules its pg_cron job
      Given the login "qa_setting_writer" has writer_setting
      When it changes "index_builder.interval_seconds" to 20
      Then the job "index builder" runs each "20 seconds"
      When it names the job "pacer" in the event of the index builder
      Then the change fails

    @pgtap:system-settings
    Scenario: A new subscription without a recovery mode gets the default settings of that time
      Given the setting "recovery.default_mode" is "DLQ_RECOVERY"
      When a subscription without a recovery mode or limit is registered
      Then it has the mode DLQ_RECOVERY and the limit of "recovery.default_limit"

    @pgtap:system-settings
    Scenario: Only writer_setting changes and reads the settings
      When a writer appends a setting with log_insert_with_retry
      Then the append fails with SQLSTATE 42501
      And only writer_setting can run system_settings_change_with_retry and system_settings_read
      And a setting without a value is an error, not a silent default

  Rule: The loader takes each value from the first source that has it

    @qa:settings
    Scenario: A variable comes before the config file, and the file before the default
      Given config.qa.json sets "pg.port" to 6432
      When EVENTLOG_PG_PORT is "7432"
      Then "pg.port" is 7432
      When EVENTLOG_PG_PORT is empty
      Then "pg.port" is 6432
      And a key that the file does not have keeps its default

    @qa:settings
    Scenario: JSON, YAML and INI give the same values, and two formats are an error
      Given config.qa.yaml and config.qa.ini set the same values
      Then the loader gives the same typed values from each
      When config.qa.json and config.qa.yaml both exist
      Then the loader stops with an error

    @qa:settings
    Scenario: A secret comes from its value, a file reference or the _FILE variable
      Given config.qa.json gives "pg.password" as {"file": "password"}
      Then "pg.password" is the text of the file, without its line end
      When EVENTLOG_PG_PASSWORD_FILE names another file
      Then that file comes first
      And an INI file gives the file of a secret as password_file

    @qa:settings
    Scenario: A wrong value, an unknown key or a path as the environment name is refused
      When a value is outside the range of its key, or of another type
      Then the loader stops with an error that names the key and the source
      When the config file has a key that is not in the schema
      Then the loader stops with an error
      When the environment name is "../qa"
      Then the loader stops with an error

    @qa:settings
    Scenario: The lint check keeps the schema, the defaults and the routines in agreement
      When a key has no default, or a default has no key
      Then make lint fails
      When a routine reads a setting that is not a key of a kind that the database holds
      Then make lint fails
