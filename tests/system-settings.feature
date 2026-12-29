Feature: Settings
  As an operator of eventlog
  I want to change the settings of the system in one config, at run time where possible
  So that each environment can have its own values, with an audit of each change

  The settings are the keys of config.schema.json, with their defaults in config.default.json
  (RFC 0058). A value comes from the variable EVENTLOG_<SECTION>_<NAME> first, then from the
  file config.<env>.json, .yaml or .ini in the root, then from the default. The kind of a key
  tells how its value applies. The schema has two objects: build and runtime. A build setting
  has no kind: the build writes its value into the definitions, as tests/config/build.feature
  specifies. The database holds the keys of the kinds CALL, RUN and SCHEDULE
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
      When it changes "connection_watcher.interval_ms" to 2000
      Then system_setting_value returns 2000 for the key
      When it changes the key to 60000, or to the text "2 seconds"
      Then the change fails
      When it gives the key "index_builder.interval_seconds" in the event of the connection watcher
      Then the change fails

    @pgtap:system-settings
    Scenario: A change of a schedule key reschedules its pg_cron job
      Given the login "qa_setting_writer" has writer_setting
      When it changes "index_builder.interval_seconds" to 20
      Then the job "index builder" runs each "20 seconds"
      When it names the job "pacer" in the event of the index builder
      Then the change fails

    @pgtap:system-settings
    Scenario: The entry point refuses a key that is a build setting now
      Given the contract of the event "recovery default mode changed" is in the database
      When the login "qa_setting_writer" changes "recovery.default_mode"
      Then the change fails with SQLSTATE 22023
      And no event is stored

    @pgtap:system-settings
    Scenario: Only writer_setting changes and reads the settings
      When a writer appends a setting with log_insert_with_retry
      Then the append fails with SQLSTATE 42501
      And only writer_setting can run system_settings_change_with_retry and system_settings_read
      And a setting without a value is an error, not a silent default

  Rule: The build writes each build setting into the definitions

    @pgtap:system-settings
    Scenario: A new subscription without a recovery mode gets the default mode and limit of the build
      When a subscription without a recovery mode or limit is registered
      Then its event and its row have the values of "recovery.default_mode" and "recovery.default_limit"
      And the work of a consumer group with no matching subscription has the same mode and limit
      And the consumer group "index builder" has the mode ACK_RECOVERY with no limit

    @qa:settings
    Scenario: Each value of the highest row limit is enough for the reads and for the portal
      Given the lowest value of "limits.read_rows" is 10000
      Then the default row limit of each list read is not above it
      And no request of the portal asks for more rows
      When the config sets a lower value
      Then the build stops with an error that names the key

    @qa:settings
    Scenario: Each build setting is a literal in the lineage files that read it
      Given config.qa.json sets one build setting to another value
      When the build renders the lineage
      Then only the files that read the setting change
      And no file has a placeholder or a constant in place of the setting

    @qa:settings
    Scenario: The build stops at a placeholder that it cannot replace
      When a lineage file names a key that is not in the object build
      Or it asks for the seconds of a key that is not in milliseconds
      Then the build stops with an error that names the file and the key
      And a text never becomes SQL

    @qa:settings
    Scenario: The definitions of a database show the build settings that wait for an upgrade
      Given a database from a build with the defaults
      When the config has another batch limit
      Then the report gives both values, and says that the change is pending until make upgrade
      When a routine is not the one of the lineage
      Then the report says that it cannot find the value

  Rule: An upgrade replaces the routines that differ from the build

    tests/config/upgrade.feature specifies the upgrade of a database.

    @qa:settings
    Scenario: The plan of an upgrade has only the routines that differ
      Given a database from a build with the defaults
      When the config sets another batch limit
      Then the plan replaces only the routines that read it
      And a second plan replaces none

    @qa:settings
    Scenario: The plan stops when a value of the database would be lost
      When the database has another build value, and the config does not set the key
      Or a routine still reads a moved key at run time, and its value is not the one of the build
      Then the plan has no change, and gives both values

    @qa:settings
    Scenario: The plan stops when it does not know a value of the database
      Given a routine of an earlier release has no line that gives the value of a build setting
      When the config does not set the key
      Then the plan has no change, and gives each such key with its default
      When the config sets the key
      Then the plan replaces the routine, with a note

    @qa:settings
    Scenario: The plan stops at a change that is not a routine
      When a table, an index, a trigger, a job, a grant or a runtime setting is new or different
      Then the plan names it
      And an object that is only in the database stays, with a note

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
    Scenario: A config file of the old layout is refused with the new place of each key
      Given config.qa.json has the section "pg" at the top level
      Then the loader stops with an error that says to move "pg.port" to "runtime.pg.port"
      When a build setting is in the object runtime, or in two places
      Then the loader stops with an error that names its place

    @qa:settings
    Scenario: The lint check keeps the schema, the defaults and the routines in agreement
      When a key has no default, or a default has no key
      Then make lint fails
      When a routine reads a setting that is not a key of a kind that the database holds
      Then make lint fails
      When no lineage file reads a build setting, or a kernel file reads one
      Then make lint fails
      When a build setting is a secret or a free text, or its key is also in runtime
      Then make lint fails
