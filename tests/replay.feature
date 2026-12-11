Feature: Events replay in event_id order
  As the owner of the event store
  I want stored events to rebuild the state when they are applied again in event_id order
  So that the log stays the source of truth for the state and the structure

  See ADR B02 and RFC 0014. A replay applies stored events, in event_id order, to a state that
  does not record them yet. Values decided at append time, such as an allocated contract version,
  matched groups or a selected consumer, are applied as stored.
  The replay appends with the owner's rights, through log_insert or by inserting into
  log. Application logins cannot do either.
  The test observer has explicit SELECT grants on the application tables.
  The rebuilt structure is covered in structure-from-events.feature.

  @qa:replay-order
  Scenario Outline: Each event comes after the events that its projection depends on
    Given the integration probes appended more than 100 events from many sessions
    When the observer checks the rule "<rule>" over all stored events
    Then no event breaks it

    Examples:
      | rule                                                                                                                        |
      | each event comes after the "contract registered" event of its aggregate, event and version                                 |
      | each "event queued" event comes after the published event that it names                                                     |
      | each consumer in "event queued" or "event assigned" comes after that queueing and after its "consumer registered"           |
      | each "event confirmed" and "event finalized" comes after the event that assigned it to that consumer                        |
      | each "event released" comes after the assignment that it releases and after its "consumer unregistered"                     |
      | each "event recovered" and "event dead-lettered" comes after its assignment and after the "connection closed" of its consumer |
      | each "dead letter handled" comes after its "event dead-lettered" and after its handler's "consumer registered" in the group |

  @pgtap:validator-lifecycle
  Scenario: A replay onto a state that records the version fails
    Given version 1.0 of "qa lifecycle", "created" is registered
    When the owner appends the stored event "contract registered" with {"aggregate":"qa lifecycle","event":"created","version":"1.0","schema":{}}
    Then the call raises an error: version 1.0 of qa lifecycle/created is already allocated

  @pgtap:validator-lifecycle
  Scenario: A replay registers the stored version when the state does not record it
    Given no version of "qa replay", "created" is registered
    When the owner appends the stored event "contract registered" with {"aggregate":"qa replay","event":"created","version":"3.0","format":"json-schema","schema":{}}
    Then the call succeeds
    When a "contract registered" event without a version is appended for "qa replay", "created"
    Then contract has versions 3.0 and 4.0 for "qa replay", "created"

  @qa:replay-structure
  Scenario: A replay of an event that the state already records fails
    Given a database rebuilt from the "system contract" and "system derived behavior" events
    When the first "contract registered" event is inserted again with the same aggregate, event, version and body
    Then the call raises SQLSTATE 23505
