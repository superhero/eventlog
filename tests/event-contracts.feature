Feature: Contracts
  As a writer
  I want to register usable contracts and validate events against them
  So that stored events have a known and valid structure

  This feature covers contract registration and removal through events, and event writes through
  log_insert_with_retry.
  "The writer registers S for X, E" means the writer appends "contract registered" to aggregate
  "system contract" with body {"aggregate": X, "event": E, "schema": S} through
  log_insert_with_retry. A "format" key is optional and defaults to "json-schema".
  "The registration allocates version N" means the stored event body and the contract row both
  have version N. The writer can read it with event_read when it also has reader_log.
  "The writer removes X, E, N" means the writer appends "contract removed" to aggregate "system contract"
  with body {"aggregate": X, "event": E, "version": N}.
  Contract keys are normalized: surrounding whitespace is trimmed, repeated spaces become one space,
  and letters are lowercased. The stored event body holds the normalized keys.
  "The table owner replays B" means the table owner appends "contract registered" with body B through
  the private log_insert, as a replay of the log does. Only a replay supplies a version.
  Each scenario starts with an isolated database and a writer login that inherits writer_log,
  without direct table privileges.
  Each procedure call runs as its own transaction.
  All scenario connections use non-superuser logins.
  A separate test observer has explicit SELECT grants on contract and log.
  Application writers receive no observer permissions.
  JSON null and SQL NULL are distinct inputs in this feature.
  Registered contracts never change. Different definitions use new versions.
  A version is "major.minor". A registration of a key that already has a version states the change:
  "minor" if each event that is valid in the new version is also valid in the last version, otherwise
  "major" (RFC 0039). Where a scenario does not state the change, the registration states "major".

  Rule: Allocate major and minor versions from the stated change

    @pgtap:validator-lifecycle @pgtap:behavior @pgtap:contract-registration
    Scenario Outline: Raise the major or the minor number of the last version
      Given "order", "created" has the versions <before>
      When the writer registers {"type":"integer"} for "order", "created" with change <change>
      Then the registration allocates version <after>

      Examples:
        | before   | change  | after |
        | none     | none    | 1.0   |
        | 1.0      | "major" | 2.0   |
        | 1.0, 3.0 | "minor" | 3.1   |
        | 2.0, 2.1 | "major" | 3.0   |

    @pgtap:validator-lifecycle
    Scenario: Reject a later version without a change
      Given "order", "created" has version 1.0
      When the writer registers {"type":"integer"} for "order", "created" without a change
      Then the call fails with SQLSTATE 22023 and a message that the registration must state the change
      And no contract row and no event row is inserted

  Rule: Register usable schemas before accepting events

    @pgtap:contract-registration
    Scenario Outline: Accept the supported JSON Schema forms
      When the writer registers <schema> for "order", "created"
      Then the registration allocates version 1.0
      And the schema is stored unchanged

      Examples:
        | schema                                                                                     |
        | {}                                                                                         |
        | true                                                                                       |
        | false                                                                                      |
        | {"type":"integer"}                                                                         |
        | {"$defs":{"id":{"type":"integer"}},"$ref":"#/$defs/id"}                                     |
        | {"type":"array","prefixItems":[{"type":"string"}],"minItems":1,"maxItems":1,"items":false} |

    @pgtap:contract-registration
    Scenario: Store a restrictive schema even when it accepts no events
      When the writer registers false for "order", "created"
      Then the registration allocates version 1.0
      And the schema is stored as the JSON boolean false
      When the writer appends {} using "order", "created", version 1.0
      Then the event write fails validation
      And no event row is inserted
      And the registered schema remains unchanged

    @pgtap:validator-lifecycle
    Scenario: Write the allocated version, normalized keys and format into the stored event
      When the writer registers {"type":"integer"} with aggregate " Orders " and event " Created "
      Then the stored "contract registered" event body is {"aggregate":"order","event":"created","version":"1.0","format":"json-schema","schema":{"type":"integer"}}

    @pgtap:validator-lifecycle
    Scenario: Reject a caller-supplied version
      When the writer appends "contract registered" with body {"aggregate":"order","event":"created","version":"7.0","schema":{}}
      Then the call fails with SQLSTATE 22023 and a message that the version is allocated
      And no contract row and no event row is inserted

    @pgtap:validator-lifecycle @qa:write-api
    Scenario Outline: Reject a schema that the validator cannot compile
      When the writer attempts to register <schema> for "order", "created"
      Then the call fails during schema validation
      And the error identifies <problem>
      And no contract row and no event row is inserted

      Examples:
        | schema                                      | problem                            |
        | {"type":"not-a-type"}                       | an invalid schema                  |
        | {"type":"string","minLength":-1}            | an invalid schema                  |
        | {"type":"object","required":"id"}           | an invalid schema                  |
        | {"type":"string","minLenght":3}             | the unknown keyword minLenght      |
        | {"$ref":"https://example.invalid/missing"}  | an unresolved reference            |
        | {"type":"string","format":"email"}          | an unknown format                  |
        | null                                        | an invalid schema value            |
        | []                                          | an invalid schema value            |
        | 42                                          | an invalid schema value            |
        | "schema"                                    | an invalid schema value            |
        | {"$async":true,"type":"integer"}            | an unsupported asynchronous schema |

    @pgtap:contract-registration
    Scenario Outline: Reject a registration body that breaks the registration contract
      When the writer appends "contract registered" with body <body>
      Then the call fails with a contract validation error
      And no contract row and no event row is inserted

      Examples:
        | body                                                               |
        | {"event":"created","schema":{}}                                    |
        | {"aggregate":"order","schema":{}}                                   |
        | {"aggregate":"order","event":"created"}                             |
        | {"aggregate":"order","event":"created","schema":{},"format":"xml"}  |
        | {"aggregate":"order","event":"created","schema":{},"extra":true}    |
        | {"aggregate":1,"event":"created","schema":{}}                        |

    @pgtap:contract-registration
    Scenario Outline: Reject contract keys that become empty after normalization
      Given aggregate and event below are JSON strings, with escape sequences decoded before the call
      When the writer registers {"type":"object"} with aggregate <aggregate> and event <event>
      Then the call fails with a contract validation error for <key>
      And no contract row is inserted

      Examples:
        | aggregate  | event     | key      |
        | ""       | "created" | /aggregate |
        | "   "    | "created" | /aggregate |
        | "\t\r\n" | "created" | /aggregate |
        | "order" | ""        | /event   |
        | "order" | "   "     | /event   |
        | "order" | "\t\r\n" | /event   |

    @pgtap:normalize @pgtap:contract-registration
    Scenario Outline: An aggregate or event is words of letters, digits, "_" and "-" (RFC 0038)
      When the writer registers {"type":"integer"} with aggregate <aggregate> and event <event>
      Then the call fails with SQLSTATE 23514 and constraint "<constraint>"
      And no contract row is inserted

      Examples:
        | aggregate        | event           | constraint                        |
        | "ord\u001fers" | "created"       | contract_aggregate_words |
        | "orders.eu"    | "created"       | contract_aggregate_words |
        | "order"       | "order's note"  | contract_event_words    |
        | "order"       | "créé"          | contract_event_words    |

    @pgtap:behavior @pgtap:normalize
    Scenario: Normalize contract keys before assigning versions
      Given "order", "created" already has version 1.0
      When the writer registers {"type":"integer"} with aggregate "  ORDERS  " and event "  Created  "
      Then the registration allocates version 2.0
      And the new row has aggregate "order" and event "created"
      And no contract row retains the input's surrounding whitespace or uppercase letters
      And version 1.0 remains unchanged

    @pgtap:normalize
    Scenario: Collapse repeated spaces inside contract keys
      When the writer registers {"type":"object"} with aggregate " QA  Spacing " and event " Order  Created "
      Then the registration allocates version 1.0 under aggregate "qa spacing" and event "order created"
      When the writer registers {"type":"object"} for "qa spacing", "order created"
      Then the registration allocates version 2.0

    @pgtap:contract-registration
    Scenario: Accept a validator function name at the 63-character limit
      Given an aggregate name consisting of 56 lowercase letters
      And an event consisting of one lowercase letter
      When the writer registers {"type":"object"} under those keys
      Then the registration allocates version 1.0
      And the generated validator name has exactly 63 characters
      And both stored keys retain their original lengths

    @pgtap:contract-registration
    Scenario: Shorten a validator function name longer than 63 characters
      Given an aggregate name consisting of 100 lowercase letters
      And an event consisting of one lowercase letter
      When the writer registers {"type":"object"} under those keys
      Then the registration allocates version 1.0
      And the generated function name is the first 63 characters of "v" and the version, the event and the aggregate, each sanitized and joined with "_"
      And both stored keys retain their original lengths
      When the writer appends {} using those keys and version 1.0
      Then the write succeeds using that shortened function name

    @pgtap:contract-registration
    Scenario: Reject registration when truncation produces an existing function name
      Given aggregate A contains 60 lowercase s characters followed by a
      And aggregate B contains 60 lowercase s characters followed by b
      And an integer schema is registered for aggregate A, event "n", version 1.0
      When the writer registers a string schema for aggregate B, event "n"
      Then the call fails because both keys produce the same shortened function name
      And no contract row is inserted for aggregate B
      And the original schema and validator remain unchanged
      When the writer appends 1 using aggregate A, event "n", version 1.0
      Then the write succeeds using the original integer validator

    @pgtap:validator-lifecycle
    Scenario: Remove non-alphanumeric characters when naming a validator function
      When the writer registers {"type":"integer"} for "order-items", "item.created"
      Then version 1.0 is registered with function name "v1_0_itemcreated_orderitems"
      And the contract retains aggregate "order-items" and event "item.created"
      When the writer appends 1 using that exact contract key and version 1.0
      Then the write succeeds

    @pgtap:validator-lifecycle
    Scenario: Give keys that differ only in where their parts meet their own validators
      Given "qa c", "ab", version 1.0 is registered with an integer schema
      When the writer registers {"type":"string"} for "bqa c", "a"
      Then the registration allocates version 1.0
      And the validators are named "v1_0_ab_qac" and "v1_0_a_bqac"

    @pgtap:contract-registration
    Scenario: Reject registration when sanitization produces an existing function name
      Given "order-items", "created", version 1.0 is registered with an integer schema
      When the writer registers {"type":"string"} for "order_items", "created"
      Then the call fails because the generated function already exists
      And the function existence check happens before Ajv compilation
      And the original schema and validator remain unchanged
      And no contract row is inserted for "order_items", "created"
      When the writer appends 1 using "order-items", "created", version 1.0
      Then the write succeeds using the original integer validator

    @pgtap:contract-registration
    Scenario: Assign versions independently for each aggregate and event
      Given "order", "created" already has versions 1.0 and 2.0
      When the writer registers another schema for "order", "created"
      Then the registration allocates version 3.0
      When the writer registers the first schema for "order", "canceled"
      Then the registration allocates version 1.0
      When the writer registers the first schema for "payments", "created"
      Then the registration allocates version 1.0
      And all previously registered schemas remain unchanged

    @pgtap:contract-registration
    Scenario: Keep a rejected schema from consuming the next version
      Given "order", "created" already has version 1.0
      When the writer attempts to register {"type":"not-a-type"} for that key
      Then the call fails and no version 2.0 row is stored
      When the writer registers {"type":"integer"} for that key
      Then the registration allocates version 2.0

    @qa:transactions
    Scenario: Serialize concurrent registrations for the same normalized key
      Given "order", "created" already has version 1.0
      And two writer sessions register valid schemas concurrently
      And one uses "order", "created" while the other uses " ORDERS ", " CREATED "
      When both registrations finish and commit
      Then their allocated versions are 2.0 and 3.0 in lock acquisition order
      And both rows belong to "order", "created"
      And neither registration fails with a duplicate version
      And the row for version 1.0 remains unchanged

    @pgtap:contract-registration
    Scenario: Allow different versions to reuse a schema identifier
      Given version 1.0 of "order", "created" is registered as:
        """json
        {"$id":"https://example.invalid/order","type":"integer"}
        """
      When the writer registers this schema for the same aggregate and event:
        """json
        {"$id":"https://example.invalid/order","type":"string"}
        """
      Then the registration allocates version 2.0
      And both schema definitions remain stored under their respective versions

  Rule: A replay registers the version that the log stored

    @pgtap:validator-lifecycle
    Scenario: Register the stored version when the state does not record it
      Given no version of "order", "replayed" is allocated
      When the table owner replays {"aggregate":"order","event":"replayed","version":"3.0","format":"json-schema","schema":{}}
      Then version 3.0 of "order", "replayed" is registered
      When the writer registers {} for "order", "replayed"
      Then the registration allocates version 4.0

    @pgtap:validator-lifecycle
    Scenario: Reject a replay onto a state that records the version
      Given "order", "created" already has version 1.0
      When the table owner replays {"aggregate":"order","event":"created","version":"1.0","schema":{}}
      Then the call raises SQLSTATE 23505 with message "contract version 1.0 of orders/created is already allocated"
      And no contract row and no event row is inserted
      And version 1.0 remains unchanged

    @pgtap:contract-registration
    Scenario: Reject a replayed version that is not major.minor
      When the table owner replays {"aggregate":"order","event":"created","version":"0.0","schema":{}}
      Then the call raises SQLSTATE 22023 with message "contract version 0.0 is not major.minor"
      And no contract row and no event row is inserted

  Rule: Contracts never change and leave only through a removal event

    @pgtap:validator-lifecycle
    Scenario: Reject a direct change to a stored contract
      Given "order", "created", version 1.0 is registered
      When the table owner updates that contract row
      Then the update fails with SQLSTATE 23001 and a hint to register a new version
      When the table owner deletes that contract row directly
      Then the delete fails with SQLSTATE 23001 and a hint to append "contract removed"
      And the contract and its validator remain unchanged

    @pgtap:validator-lifecycle
    Scenario: Remove an unused contract through an event
      Given "order", "created" has versions 1.0 and 2.0, and no event uses version 2.0
      When the writer removes " Orders ", " Created ", 2.0
      Then the call succeeds
      And the contract row for version 2.0 is deleted
      And its generated validator function is dropped
      And version 1.0 remains unchanged
      And the "contract removed" event remains in the log

    @pgtap:validator-lifecycle
    Scenario: Never reuse a removed version
      Given "order", "created" had versions 1.0 and 2.0, and version 2.0 was removed
      When the writer registers another schema for "order", "created"
      Then the registration allocates version 3.0

    @pgtap:validator-lifecycle
    Scenario: Reject removal of a contract that events use
      Given an event was appended using "order", "created", version 1.0
      When the writer removes "order", "created", 1.0
      Then the call fails with a foreign key violation
      And the contract, its validator and the event remain unchanged

    @pgtap:contract-registration
    Scenario: Reject removal of a missing contract
      When the writer removes " Order ", "missing", 1.0
      Then the call fails with SQLSTATE 42704 and message "contract order/missing/1.0 does not exist"
      And no contract row changes
      And no "contract removed" event is stored

  Rule: Accept only events that match their registered schema

    Background:
      When the writer registers this schema for "order", "created":
        """json
        {
          "type": "object",
          "required": ["id", "customer", "lines"],
          "properties": {
            "id": {"type": "integer", "minimum": 1},
            "customer": {
              "type": "object",
              "required": ["id"],
              "properties": {"id": {"type": "integer"}},
              "additionalProperties": false
            },
            "lines": {
              "type": "array",
              "minItems": 1,
              "items": {
                "type": "object",
                "required": ["sku", "quantity"],
                "properties": {
                  "sku": {"type": "string"},
                  "quantity": {"type": "integer", "minimum": 1}
                },
                "additionalProperties": false
              }
            }
          },
          "additionalProperties": false
        }
        """
      Then the registration allocates version 1.0
      And exactly one contract row is stored for "order", "created", version 1.0
      And the stored schema equals the submitted JSON value
      Given the valid event is:
        """json
        {"id": 123, "customer": {"id": 7}, "lines": [{"sku": "A", "quantity": 2}]}
        """

    @pgtap:behavior @pgtap:schema-validation-procedure
    Scenario Outline: Reject a write unless the complete contract key is registered
      When the writer calls log_insert_with_retry with "<aggregate>", root "123", "<event>", version <version>, and the valid event
      Then the call fails because no contract exists for that exact key
      And no event row is inserted

      Examples:
        | aggregate | event      | version |
        | unknown | created   | 1       |
        | orders  | unknown   | 1       |
        | orders  | created   | 2       |
        | ORDERS  | created   | 1       |
        | orders  | CREATED   | 1       |

    @pgtap:contract-registration
    Scenario Outline: Reject event keys containing the reserved Unit Separator
      Given aggregate and event below are JSON strings, with escape sequences decoded before the call
      When the writer appends the valid event using aggregate <aggregate>, event <event>, and version 1.0
      Then the call raises SQLSTATE 23503, because no contract exists for that exact key
      And no event row is inserted

      Examples:
        | aggregate          | event              |
        | "ord\u001fers"   | "created"         |
        | "order"         | "cre\u001fated"   |

    @pgtap:contract-registration
    Scenario Outline: Reject SQL NULL for each required event input
      Given the attempted call uses "order", root "123", "created", version 1.0, and the valid event
      When the writer replaces <input> with SQL NULL and calls log_insert_with_retry
      Then the call raises <error>
      And no event row is inserted

      Examples:
        | input      | error                                                                |
        | aggregate  | an error: no contract for null/created/1.0                           |
        | root       | SQLSTATE 23502                                                       |
        | event      | an error: no contract for order/null/1.0                             |
        | version    | an error: no contract for order/created/null                         |
        | event_body | an error: invalid contract order/created/1.0: event must be object   |

    @pgtap:schema-validation-procedure
    Scenario: Accept JSON null when the schema permits it while rejecting SQL NULL
      Given the writer registers {"type":"null"} for "order", "cleared"
      And the registration allocates version 1.0
      When the writer appends JSON null using "order", "cleared", version 1.0
      Then the call succeeds and returns an event ID
      And exactly one event row is stored under that identifier
      And its payload is the JSON value null rather than SQL NULL
      When the writer appends SQL NULL using the same contract key
      Then the call fails because the payload column cannot contain SQL NULL
      And no additional event row is inserted
      And the previously stored JSON null event remains unchanged

    @pgtap:contract-registration
    Scenario: Reject an event before its contract exists and accept it after registration
      Given no contract exists for "payments", "received", version 1.0
      When the writer appends {"amount": 10} using that key
      Then the write fails because no contract exists for that key
      When the writer registers this schema for "payments", "received":
        """json
        {
          "type": "object",
          "required": ["amount"],
          "properties": {"amount": {"type": "number"}}
        }
        """
      Then the registration allocates version 1.0
      When the writer retries {"amount": 10} using "payments", "received", version 1.0
      Then the write succeeds
      And exactly one event is stored for that key

    @pgtap:behavior @qa:write-api
    Scenario Outline: Reject data that does not match the registered structure
      Given the attempted payload is <payload>
      When the writer appends it using "order", "created", version 1.0
      Then the call fails with a schema validation error
      And the diagnostics identify <problem>
      And no event row is inserted

      Examples:
        | payload                                                                                  | problem                            |
        | []                                                                                    | the top-level object type          |
        | "order"                                                                               | the top-level object type          |
        | null                                                                                  | the top-level object type          |
        | {"customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}                               | the missing id property            |
        | {"id":"123","customer":{"id":7},"lines":[{"sku":"A","quantity":2}]}                    | the integer type at /id            |
        | {"id":123,"customer":7,"lines":[{"sku":"A","quantity":2}]}                             | the object type at /customer       |
        | {"id":123,"customer":{},"lines":[{"sku":"A","quantity":2}]}                            | the missing customer id            |
        | {"id":123,"customer":{"id":7},"lines":{}}                                              | the array type at /lines           |
        | {"id":123,"customer":{"id":7},"lines":[]}                                              | the minimum length at /lines       |
        | {"id":123,"customer":{"id":7},"lines":["A"]}                                           | the object type at /lines/0        |
        | {"id":123,"customer":{"id":7},"lines":[{"sku":"A"}]}                                   | the missing line quantity          |
        | {"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":"2"}]}                    | the integer type at /lines/0/quantity |
        | {"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":0}]}                      | the minimum at /lines/0/quantity   |
        | {"id":123,"customer":{"id":7},"lines":[{"sku":"A","quantity":2}],"debug":true}         | the undeclared debug property      |

    @pgtap:log-procedures @qa:write-api
    Scenario: Store an event that matches every part of the contract
      When the writer appends the valid event using "order", "created", version 1.0
      Then the call returns an event ID
      And exactly one event row is stored with that identifier
      And its aggregate is "order", its event is "created", and its version is 1
      And its payload equals the submitted JSON value

    @pgtap:contract-registration
    Scenario: Accept a corrected payload after rejecting the original attempt
      Given the writer tried the valid event with its line quantity changed to "2"
      And the call failed with a type validation error
      When the writer retries with the valid event containing the integer quantity 2
      Then the write succeeds
      And only the corrected event is stored

    @pgtap:contract-registration
    Scenario: Validate against the requested version rather than another version that would accept the event
      Given version 2.0 of "order", "created" is registered with this schema:
        """json
        {
          "type": "object",
          "required": ["id"],
          "properties": {"id": {"type": "string"}},
          "additionalProperties": false
        }
        """
      When the writer appends {"id": "external-123"} using "order", "created", version 1.0
      Then the write fails against version 1.0
      And no event row is inserted for that attempt
      When the writer appends {"id": "external-123"} using "order", "created", version 2.0
      Then the write succeeds
      And the stored event references version 2.0

    @pgtap:contract-registration
    Scenario: Preserve earlier events when a later write is rejected
      Given the writer successfully appended the valid event using "order", "created", version 1.0
      When the writer appends {} using the same key in a separate call
      Then the new write fails with a schema validation error
      And the previously committed event remains unchanged
      And no event row is inserted for the rejected attempt

  @pgtap:schema-validation-errors
  Rule: A validation error lists each kind of problem once

    A kind is one schema rule with one message, at any position. The message lists each kind once,
    at its first position, with "(N times)" when it occurs more than once. Kinds are ordered by the
    depth of their first position, the shallowest first, and then by first appearance. At most 10
    kinds are listed.

    Scenario: List each kind once with its count and its first position
      Given "order", "batched" version 1.0 requires each of "items" to have string properties "a" to "f"
      When the writer appends 50 items with a number "a", where the first 10 items also have a number "b" to "f"
      Then the call raises an error: invalid contract orders/batched/1: 100 errors of 6 kinds: event/items/0/a must be string (50 times); event/items/0/b must be string (10 times); event/items/0/c must be string (10 times); event/items/0/d must be string (10 times); event/items/0/e must be string (10 times); event/items/0/f must be string (10 times)
      And no event row is inserted

    Scenario: List a shallow kind before a deeper kind that appears first
      Given "order", "nested" version 1.0 requires string properties "deep"."x"."y" and "shallow"
      When the writer appends {"deep":{"x":{"y":1}},"shallow":1}
      Then the call raises an error: invalid contract orders/nested/1: 2 errors of 2 kinds: event/shallow must be string; event/deep/x/y must be string

    Scenario: List at most 10 kinds and count the others
      Given "order", "wide" version 1.0 requires string properties "p01" to "p10", and string properties "a" and "b" inside "n"
      When the writer appends {"n":{"a":1,"b":1},"p01":1,"p02":1,"p03":1,"p04":1,"p05":1,"p06":1,"p07":1,"p08":1,"p09":1,"p10":1}
      Then the call raises an error: invalid contract orders/wide/1: 12 errors of 12 kinds: event/p01 must be string; event/p02 must be string; event/p03 must be string; event/p04 must be string; event/p05 must be string; event/p06 must be string; event/p07 must be string; event/p08 must be string; event/p09 must be string; event/p10 must be string; and 2 more kinds

    Scenario: Give a short message for one error
      Given "order", "nested" version 1.0 requires string properties "deep"."x"."y" and "shallow"
      When the writer appends {"shallow":1}
      Then the call raises an error: invalid contract orders/nested/1: event/shallow must be string

  Rule: An event body has a size limit (RFC 0034)

    The limit is in bytes of the JSONB form of the body, before compression. The build
    setting limits.event_body_bytes gives it (RFC 0058), with a default of 1 MiB. A structure event
    that replaces event_body_limit changes it. The append and publish entry
    points check it. Structure events and the system's own appends are not limited.

    @pgtap:body-limit
    Scenario: Reject a body over the limit before validation
      Given the limit is 200 bytes
      When the writer appends a body of more than 200 bytes through log_insert_with_retry
      Then the call raises SQLSTATE 54000 with the size and the limit in the message
      When the publisher publishes a body of more than 200 bytes
      Then the call raises SQLSTATE 54000
      And no event over the limit is stored
      And a body over the limit for an event with no contract also raises SQLSTATE 54000
      And a body within the limit is appended

    @pgtap:body-limit
    Scenario: A compressed body is measured before compression
      Given the limit is 200 bytes
      And a body of more than 200 bytes is read from a table, compressed below 200 bytes
      When the writer appends it
      Then the call raises SQLSTATE 54000

    @pgtap:body-limit
    Scenario: Structure events and system appends are not limited
      Given the limit is 200 bytes
      When the owner appends a "system derived behavior" event of more than 200 bytes
      Then the event is appended
      When the system appends an event of more than 200 bytes with log_insert
      Then the event is appended

    @pgtap:body-limit
    Scenario: A role check fails before the size check
      Given the limit is 200 bytes
      When the writer appends "event dead-lettered" with a body of more than 200 bytes through log_insert_with_retry
      Then the call raises SQLSTATE 42501

    @pgtap:body-limit
    Scenario: A limit of NULL rejects each body
      Given event_body_limit returns NULL
      When the writer appends a body of any size
      Then the call raises SQLSTATE 54000

    @pgtap:body-limit
    Scenario: The limit is private, with a default of 1 MiB
      Then event_body_limit returns 1048576
      And writer_log cannot execute event_body_limit, event_body_size, event_body_oversized or event_body_check

  Rule: An idempotent contract stores one event of its name in each root (RFC 0057)

    "The writer registers X, E as idempotent" means the registration body has "idempotent": true.
    Without the key, a new contract is not idempotent, and a new version takes the property of
    the registered versions. All versions of an event have the same property.

    @pgtap:idempotent-events
    Scenario: The contract stores the idempotent property
      When the writer registers "order", "requested" as idempotent
      Then the contract row of "order", "requested" is idempotent
      And a registration with an idempotent value that is not a boolean is rejected

    @pgtap:idempotent-events
    Scenario: A repeated append of an idempotent event returns the event that exists
      Given the writer registers "order", "requested" as idempotent
      And the writer appends "requested" to "order" with root "9" and returns ID A
      When the writer appends "requested" to "order" with root "9" again, with another body
      Then the call returns ID A, with no error
      And root "9" has one "requested" event, with the first body

    @pgtap:idempotent-events
    Scenario: Another root, and an event that is not idempotent, are appended as before
      Given the writer registers "order", "requested" as idempotent
      And the writer registers "order", "noted" without the key
      When the writer appends "requested" to roots "9" and "10", and "noted" twice to root "9"
      Then root "10" gets its own event, and root "9" has two "noted" events

    @pgtap:idempotent-events
    Scenario: Another version of the event counts
      Given root "9" has "requested" 1.0 of an idempotent contract
      When the writer appends "requested" 2.0, also idempotent, to root "9"
      Then the call returns the ID of the 1.0 event

    @pgtap:idempotent-events
    Scenario: A skipped publication is not queued
      Given the writer registers "order", "requested" as idempotent, and a group subscribes to it
      When the publisher publishes "requested" to root "9" twice, then publishes it as due work
      Then each call returns the same ID, and the group has one "event queued" for it

    @pgtap:idempotent-events
    Scenario: The batch forms skip each item whose root has the event
      Given the writer registers "order", "requested" as idempotent
      When the writer appends a batch with the roots "1", "1", "9" and "2", and root "9" has the event
      Then the batch returns 4 IDs: the first two are equal, the third is the ID of the event of root "9"
      And the publish batch and the due batch follow the same rule, and queue each event once

    @pgtap:idempotent-events
    Scenario: All versions of an event have the same idempotent property
      Given the writer registers "order", "requested" as idempotent
      When the writer registers a new version of "order", "requested" without the key
      Then the new version is idempotent, and its registration body stores it
      And a new version with "idempotent": false is rejected with SQLSTATE 22023
      And a new version of an event that is not idempotent, with "idempotent": true, is rejected with SQLSTATE 22023

    @pgtap:idempotent-events
    Scenario: After the removal of all versions, a registration sets the property again
      Given the writer registers "order", "once" without the key, and removes version 1.0
      When the writer registers "order", "once" as idempotent, with a major change
      Then version 2.0 of "order", "once" is idempotent

    @pgtap:idempotent-events
    Scenario: A stale cache does not let an append of a removed contract succeed as a skip
      Given root "9" has "gone" 1.0 of an idempotent contract
      And version 2.0 of "gone" is registered and removed, and a session still caches it
      When that session appends "gone" 2.0 to root "9"
      Then the append fails on the foreign key with SQLSTATE 23503, and is not skipped

    @pgtap:idempotent-events
    Scenario: A schedule of an idempotent event goes on when its root has the event
      Given root "9" has "requested" of an idempotent contract
      And a schedule publishes "requested" to root "9", with another version and body
      When the schedule runs twice
      Then each run returns the ID of the event that exists, and root "9" has one "requested" event
      And each "schedule run" records "skipped": true
      And the schedule moves on to its next run

    @pgtap:idempotent-events
    Scenario: A replay onto a state that records an idempotent event fails
      Given root "9" has "requested" of an idempotent contract
      When the table owner inserts the stored event again, with its connection, as a replay does
      Then the insert fails with SQLSTATE 23505, and is not skipped

    @pgtap:idempotent-probe-plan
    Scenario: The probe of an idempotent append reads the log only by its key
      Given one root of another aggregate has 60,000 events
      When the session uses the generic plan of the probe
      Then the plan has no join, and reads the log only by an index condition
      And the probe gives the event of a root that has it, and NULL for a root that does not

    @qa:write-api
    Scenario: Two concurrent appends of one idempotent event store one event
      Given the writer registers "order", "requested" as idempotent
      When two writers append "requested" to the new root "race" at the same time
      Then root "race" has one event, and both calls return its ID

    @qa:write-api
    Scenario Outline: An idempotent append needs READ COMMITTED
      When the writer appends an idempotent event under <level>
      Then the call fails with SQLSTATE 25000 and a message that it needs READ COMMITTED

      Examples:
        | level           |
        | REPEATABLE READ |
        | SERIALIZABLE    |
