Feature: JSON Schema validation
  As a schema author
  I want the JavaScript validator to enforce the contract I declare
  So that applications can check JSON data against that contract

  This feature specifies src/plv8/ajv.js and the Ajv instances it creates.
  The module sets globalThis.ajvCompiler, which returns a new Ajv instance for each call, and
  globalThis.ajvStandaloneCode, which turns a compiled validator into standalone code.
  "I compile S" means ajvCompiler().compile(S): each compilation uses a new instance, as each
  registration does.
  Database permissions, persistence, and trigger caching have separate responsibilities.
  The message that a rejected event write raises is covered in event-contracts.feature.
  The scenarios run in the plv8 runtime of one database session, without registered application
  schemas. plv8 has a console, so the first scenario removes it.

  Background:
    Given the plv8 runtime of a database session
    And the module "src/plv8/ajv.js" has been loaded

  @pgtap:json-schema
  Scenario: Start with a validator that works in the database JavaScript runtime
    Given the runtime has no console
    When the module "src/plv8/ajv.js" is loaded again
    Then globalThis.ajvCompiler and globalThis.ajvStandaloneCode are defined
    When I compile the schema:
      """json
      {"type": "object"}
      """
    And I validate the event:
      """json
      {}
      """
    Then validation succeeds without requiring a console

  @pgtap:json-schema
  Scenario Outline: Establish the JSON types before describing an order
    When I compile the schema:
      """json
      {"type": "<type>"}
      """
    Then the event <accepted> passes validation
    And the event <rejected> fails validation

    Examples:
      | type    | accepted | rejected |
      | object  | {}       | []       |
      | array   | []       | {}       |
      | string  | "order"  | 42       |
      | integer | 42       | 4.2      |
      | number  | 4.2      | "4.2"    |
      | boolean | true     | "true"   |
      | null    | null     | "null"   |

  @pgtap:json-schema
  Scenario: Require an order identifier and refuse undeclared fields
    When I compile the schema:
      """json
      {
        "type": "object",
        "required": ["id"],
        "properties": {"id": {"type": "integer"}},
        "additionalProperties": false
      }
      """
    Then the event {"id": 123} passes validation
    And the event {} fails validation with keyword "required"
    And the event {"id": "123"} fails validation at "/id" with keyword "type"
    And the event {"id": 123, "debug": true} fails validation with keyword "additionalProperties"

  @pgtap:json-schema
  Scenario: Give the order identifier, reference, and status meaningful limits
    When I compile the schema:
      """json
      {
        "type": "object",
        "required": ["id", "reference", "status"],
        "properties": {
          "id": {"type": "integer", "minimum": 1, "maximum": 999},
          "reference": {"type": "string", "minLength": 3, "maxLength": 6, "pattern": "^ORD"},
          "status": {"enum": ["draft", "confirmed"]}
        }
      }
      """
    Then the event {"id": 1, "reference": "ORD", "status": "draft"} passes validation
    And the event {"id": 999, "reference": "ORD123", "status": "confirmed"} passes validation
    And the event {"id": 0, "reference": "OR", "status": "unknown"} fails validation
    And the event {"id": 1000, "reference": "ORD1234", "status": "draft"} fails validation
    And the event {"id": 1, "reference": "BAD", "status": "draft"} fails validation

  @pgtap:json-schema
  Scenario: Add a customer and a nonempty list of distinct order lines
    When I compile the schema:
      """json
      {
        "type": "object",
        "required": ["customer", "lines"],
        "properties": {
          "customer": {
            "type": "object",
            "required": ["id"],
            "properties": {"id": {"type": "integer"}}
          },
          "lines": {
            "type": "array", "minItems": 1, "maxItems": 2, "uniqueItems": true,
            "items": {
              "type": "object", "required": ["sku", "quantity"],
              "properties": {
                "sku": {"type": "string"},
                "quantity": {"type": "integer", "minimum": 1}
              }
            }
          }
        }
      }
      """
    Then the event {"customer": {"id": 7}, "lines": [{"sku": "A", "quantity": 1}]} passes validation
    And the event {"customer": {}, "lines": []} fails validation
    And the event {"customer": {"id": 7}, "lines": [{"sku": "A", "quantity": 0}]} fails validation at "/lines/0/quantity"
    And the event {"customer": {"id": 7}, "lines": [{"sku": "A", "quantity": 1}, {"sku": "A", "quantity": 1}]} fails validation with keyword "uniqueItems"
    And the event {"customer": {"id": 7}, "lines": [{"sku": "A", "quantity": 1}, {"sku": "B", "quantity": 1}, {"sku": "C", "quantity": 1}]} fails validation with keyword "maxItems"

  @pgtap:json-schema
  Scenario: Reuse a local definition for each order identifier
    When I compile the schema:
      """json
      {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$defs": {"identifier": {"type": "integer", "minimum": 1}},
        "type": "object", "required": ["id", "customerId"],
        "properties": {
          "id": {"$ref": "#/$defs/identifier"},
          "customerId": {"$ref": "#/$defs/identifier"}
        }
      }
      """
    Then the event {"id": 123, "customerId": 7} passes validation
    And the event {"id": 123, "customerId": 0} fails validation at "/customerId"

  @pgtap:json-schema
  Scenario: Require shipping details only for an order that needs delivery
    When I compile the schema:
      """json
      {
        "type": "object", "required": ["delivery"],
        "properties": {
          "delivery": {"type": "boolean"},
          "address": {"type": "string", "minLength": 1}
        },
        "if": {"properties": {"delivery": {"const": true}}, "required": ["delivery"]},
        "then": {"required": ["address"]}
      }
      """
    Then the event {"delivery": false} passes validation
    And the event {"delivery": true, "address": "Main Street"} passes validation
    And the event {"delivery": true} fails validation with keyword "required"
    And the event {"delivery": true, "address": ""} fails validation at "/address"

  @pgtap:json-schema
  Scenario: Use the 2020-12 tuple rules for an order position
    When I compile the schema:
      """json
      {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "array",
        "prefixItems": [{"type": "string"}, {"type": "integer"}],
        "minItems": 2, "maxItems": 2, "items": false
      }
      """
    Then the event ["A", 2] passes validation
    And the event [2, "A"] fails validation
    And the event ["A"] fails validation
    And the event ["A", 2, true] fails validation

  @pgtap:json-schema
  Scenario: Combine contract fragments without permitting unknown properties
    When I compile the schema:
      """json
      {
        "type": "object",
        "allOf": [
          {"properties": {"id": {"type": "integer"}}, "required": ["id"]},
          {"properties": {"status": {"const": "confirmed"}}, "required": ["status"]}
        ],
        "unevaluatedProperties": false
      }
      """
    Then the event {"id": 123, "status": "confirmed"} passes validation
    And the event {"id": 123, "status": "confirmed", "debug": true} fails validation with keyword "unevaluatedProperties"

  @pgtap:json-schema
  Scenario: Return all independent problems so a producer can fix them together
    When I compile the schema:
      """json
      {
        "type": "object", "required": ["id", "status"],
        "properties": {"id": {"type": "integer"}, "status": {"type": "string"}},
        "additionalProperties": false
      }
      """
    And I validate the event:
      """json
      {"id": "123", "debug": true}
      """
    Then validation fails
    And the errors include a missing "status" property
    And the errors include an invalid type at "/id"
    And the errors include the undeclared "debug" property
    And each error provides a keyword, instancePath, schemaPath, params, and message

  @pgtap:json-schema
  Scenario: Report a producer mistake without silently changing its event
    When I compile the schema:
      """json
      {
        "type": "object", "required": ["id", "status"],
        "properties": {
          "id": {"type": "integer"},
          "status": {"type": "string", "default": "draft"}
        },
        "additionalProperties": false
      }
      """
    And I validate the event:
      """json
      {"id": "123", "debug": true}
      """
    Then validation fails
    And the event remains exactly {"id": "123", "debug": true}
    And no default status is inserted

  @pgtap:json-schema
  Scenario: Reuse a compiled validator without retaining old validation errors
    Given I have compiled the schema {"type": "integer"}
    When I validate the event "invalid"
    Then validation fails and the validator has errors
    When I validate the event 123 with the same validator
    Then validation succeeds and the validator errors are null
    When I validate the event false with the same validator
    Then validation fails with errors for that event

  @pgtap:json-schema
  Scenario Outline: Reject a broken contract before checking any events
    When I attempt to compile the schema <schema>
    Then compilation fails
    And the compilation error identifies <problem>
    When I compile the schema {"type": "integer"}
    Then the event 123 passes validation

    Examples:
      | schema                                                           | problem                       |
      | {"type": "not-a-type"}                                     | an invalid schema             |
      | {"type": "string", "minLength": -1}                         | an invalid schema             |
      | {"type": "string", "minLenght": 3}                          | the unknown keyword minLenght |
      | {"$ref": "https://example.invalid/unregistered"}            | an unresolved reference       |
      | {"type": "string", "format": "email"}                      | an unknown format             |

  @pgtap:json-schema
  Scenario: Compile versions with the same schema identifier independently
    Given I compile the first schema:
      """json
      {"$id": "https://example.invalid/order", "type": "integer"}
      """
    When I compile a second schema with the same identifier:
      """json
      {"$id": "https://example.invalid/order", "type": "string"}
      """
    Then both compilations succeed
    And the first validator accepts 123 and rejects "123"
    And the second validator accepts "123" and rejects 123
    And the application schema identifier is not registered for later reference resolution

  @pgtap:json-schema
  Scenario: Generate the same standalone code for a schema whatever was compiled before
    Given I compile the schema {"type": "object", "properties": {"id": {"type": "integer"}}}
    And ajvStandaloneCode gives the standalone code for that validator
    When I compile other schemas, and then that schema again
    Then ajvStandaloneCode gives the same standalone code as before
    And that code validates the event {"id": 1} without the Ajv module
