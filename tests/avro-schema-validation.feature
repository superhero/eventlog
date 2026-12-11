Feature: Avro contracts alongside JSON Schema contracts
  As an event writer
  I want to register Apache Avro contracts without changing existing JSON Schema contracts
  So that events can follow either contract format

  Each scenario starts with an isolated database initialized from the project SQL.
  All scenario connections use non-superuser logins that do not own application objects.
  Writers inherit writer_log. Publishers inherit publisher_log.
  An observer has fixture SELECT grants on contract, log, and consumer_queues.
  Writers have no direct table access.
  A contract is registered by appending "contract registered" to aggregate "system contract".
  The body holds aggregate, event, schema, and an optional format "avro" or "json-schema".
  Omitting format selects "json-schema". The stored event body records the format and the allocated version.
  Appends and publications use the existing procedures and return their IDs through OUT parameters.
  Payloads remain JSONB. Avro payloads use Avro JSON representations, including wrapped unions and strings for bytes and fixed.
  Calls run as standalone transactions unless stated otherwise.
  Cache behavior is covered in avro-schema-validation-cache.feature.
  General event locking, access control, publishing, and failure diagnostics have their own feature files.

  @pgtap:validator-lifecycle
  Scenario: Keep existing JSON Schema registration unchanged
    When the writer registers {"type":"integer"} without a format
    Then the allocated version is 1.0 and the stored format is "json-schema"
    And the stored contract registered event body has format "json-schema"
    And an integer payload passes while a string payload fails
    And JSON Schema writes do not load the Avro runtime

  @pgtap:avro-contracts
  Scenario: Register an Avro record and preserve its payload
    When the writer registers this Avro schema with format "avro":
      """json
      {
        "type": "record",
        "name": "OrderCreated",
        "fields": [
          {"name": "id", "type": "string"},
          {"name": "count", "type": "int"}
        ]
      }
      """
    Then the allocated version is 1.0 and the stored format is "avro"
    When the publisher publishes {"id":"order-1","count":42}
    Then publication succeeds and stores that unchanged JSONB payload
    And subscription matching queues the event through the existing publishing flow

  @pgtap:avro-contracts
  Scenario Outline: Enforce the declared Avro types
    Given the Avro OrderCreated contract is registered
    When the event writer appends <payload>
    Then validation fails and no event is stored
    And the error identifies the invalid field <path>

    Examples:
      | payload                              | path   |
      | {"id":42,"count":1}                | /id    |
      | {"id":"order-1"}                   | /count |
      | {"id":"order-1","count":1.5}        | /count |
      | {"id":"order-1","count":2147483648} | /count |

  @pgtap:avro-contracts
  Scenario Outline: Validate the supported Avro data representations
    Given the Avro schema <schema> is registered
    Then payload <valid> passes and payload <invalid> fails

    Examples:
      | schema                                                              | valid                   | invalid       |
      | "null"                                                        | null                    | "null"        |
      | ["null","string"]                                             | {"string":"hello"}      | "hello"       |
      | {"type":"enum","name":"State","symbols":["ONLINE","OFFLINE"]} | "ONLINE"                | "BUSY"        |
      | {"type":"array","items":"int"}                                | [1,2]                   | [1,"2"]       |
      | {"type":"map","values":"long"}                                | {"count":42}            | {"count":"42"} |
      | "bytes"                                                       | "abc"                   | [97,98,99]    |
      | {"type":"fixed","name":"Code","size":2}                       | "ab"                    | "abc"         |

  @pgtap:avro-contracts
  Scenario: Validate missing defaulted fields without modifying stored data
    Given an Avro record declares required field "id" as string
    And it declares "data" as bytes with default ""
    When the event writer appends {"id":"order-1"}
    Then the append succeeds
    And the stored payload remains {"id":"order-1"}

  @pgtap:avro-contracts
  Scenario: Follow Avro behavior for undeclared record fields
    Given the Avro OrderCreated contract is registered
    When the event writer appends {"id":"order-1","count":1,"extra":true}
    Then validation succeeds
    And the extra property remains in the stored payload
    And JSON Schema contracts still enforce their own additionalProperties rules

  @pgtap:avro-contracts
  Scenario: Share contract versions across formats for one event key
    Given version 1.0 of "order", "changed" is a JSON Schema integer contract
    When the writer registers an Avro string contract for that same key
    Then the allocated version is 2.0
    And version 1.0 still accepts integers while version 2.0 accepts strings
    And each stored contract retains its format

  @pgtap:avro-contracts
  Scenario: Reject an invalid Avro registration with its format in diagnostics
    When the writer registers {"type":"not-a-type"} with format "avro"
    Then registration fails with "invalid schema", the contract key and "(format avro)"
    And registration stores no event, contract or validator

  @pgtap:avro-contracts
  Scenario: Reject an unsupported format
    When the writer registers a schema with format "unsupported"
    Then registration fails because the contract registered contract rejects the format

  @pgtap:behavior
  Scenario: Accept a valid event and reject an invalid one for an Avro primitive contract
    When the writer registers "int" with format "avro" for "order", "counted"
    Then the allocated version is 1.0
    When the writer appends 42 using "order", "counted", version 1.0
    Then the append succeeds
    When the writer appends "wrong" using that key
    Then the call raises an error: invalid contract orders/counted/1
    And no event is stored for that attempt

  @pgtap:schema-validation-procedure
  Scenario: Store JSON null for an Avro null contract
    Given the Avro schema "null" is registered for "order", "cleared"
    When the writer appends JSON null using "order", "cleared", version 1.0
    Then the append succeeds
    And the stored payload is JSON null rather than SQL NULL

  @pgtap:schema-validation-procedure
  Scenario Outline: Accept a union value keyed by its branch name
    Given the Avro schema <schema> is registered for "order", "stored"
    When the writer appends <body> using "order", "stored", version 1.0
    Then the append succeeds

    Examples:
      | schema                                                                                                        | body                  |
      | {"type":"record","name":"qa_union","fields":[{"name":"d","type":["null","bytes"]}]}                           | {"d":{"bytes":"abc"}} |
      | {"type":"record","name":"qa_named_union","fields":[{"name":"d","type":["null",{"type":"fixed","name":"qa_md5","size":2}]}]} | {"d":{"qa_md5":"ab"}} |

  @pgtap:schema-validation-errors
  Scenario: List each Avro error message once with its count
    Given the Avro schema {"type":"array","items":"int"} is registered for "order", "counts"
    When the writer appends ["a","b",3] using "order", "counts", version 1.0
    Then the call raises an error: invalid contract orders/counts/1: 2 errors of 1 kind: event/0 must match Avro int (2 times)
    And no event is stored for that attempt
