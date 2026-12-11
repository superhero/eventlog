Feature: Sign in and use the admin portal
  As an administrator of the event log
  I want a portal that uses my own database login
  So that the database decides what I can see and change

  make check-portal runs these scenarios with Vitest, on one disposable database. Each
  scenario starts its own portal server. The logins are in tests/portal/logins.ts.

  Scenario: A login signs in, and gets its permission roles
    When the operator signs in
    Then the answer has status 200
    And the session is an event session with the role "reader_structure"
    And the cookie of the session is HttpOnly, SameSite=Strict and Secure

  Scenario: A wrong password fails the sign-in
    When the operator signs in with the password "wrong"
    Then the answer has status 401
    And the error contains "the sign-in failed"

  Scenario: A superuser cannot sign in, with the same answer as a wrong password
    When the setup administrator signs in
    Then the answer has status 401
    And the error contains "the sign-in failed"

  Scenario: A login with CREATEROLE gets a logins session, without the event database
    When the admin signs in
    Then the session is a logins session
    When the admin reads "/api/contracts"
    Then the answer has status 403
    And the error contains "works only on the logins database"
    When the admin reads "/api/logins"
    Then the answer has status 200

  Scenario: A login without the permission role gets the error of PostgreSQL
    Given the reader signs in
    When the reader reads "/api/contracts"
    Then the answer has status 403
    And the error contains "permission denied"

  Scenario: A request without a session is refused
    When an anonymous client reads "/api/contracts"
    Then the answer has status 401

  Scenario: A change request without the Origin of the portal is refused
    Given the operator signs in
    When the operator registers a contract for aggregate "order" with the Origin "https://other.example"
    Then the answer has status 403
    When the operator registers a contract for aggregate "order" without an Origin
    Then the answer has status 403
    And the contracts have no aggregate "order"

  Scenario: A change request that is not JSON is refused
    Given the operator signs in
    When the operator signs out with the content type "text/plain"
    Then the answer has status 415

  Scenario: The operator registers a contract, and the portal lists it
    Given the operator signs in
    When the operator registers a contract for aggregate "order"
    Then the answer has status 200
    And the contracts have the aggregate "order" with version "1.0"

  Scenario: The administrator creates a login with a generated password
    Given the admin signs in
    When the admin creates the login "clerk" with the roles "reader_log" and "reader_structure"
    Then the answer has status 200
    And the login "clerk" has the roles "reader_log" and "reader_structure"
    And the password of the login "clerk" is stored as a SCRAM-SHA-256 verifier
    And the login "clerk" signs in with its password

  Scenario: The administrator cannot create a login with a role that is not a permission role
    Given the admin signs in
    When the admin creates the login "intruder" with the roles "owner_log" and "reader_log"
    Then the answer has status 400
    And the login "intruder" does not exist

  Scenario: A login changes its own password
    Given the admin creates the login "changer" with the roles "reader_log" and "reader_structure"
    And the login "changer" signs in with its password
    When the login "changer" changes its password
    Then the answer has status 200
    And the login "changer" signs in with its new password

  Scenario: Sign-out ends the session
    Given the operator signs in
    When the operator signs out
    And the operator reads "/api/session"
    Then the answer has status 401

  Scenario: The portal handles a dead letter as its own connection, and gets the error of the database
    Given the operator signs in
    When the operator handles a dead letter
    Then the answer has status 400
    And the error contains "is not a dead letter"

  Scenario: The portal unregisters another consumer only when it is online
    Given the operator signs in
    When the operator unregisters a consumer that is not online
    Then the answer has status 400
    And the error contains "is not online"

  Scenario: The static files have a strict Content Security Policy
    When an anonymous client reads "/overview"
    Then the answer has status 200
    And the answer has the header "content-security-policy" with "default-src 'self'"
    And the answer has the header "x-frame-options" with "DENY"

  Scenario: A path outside the browser part is not served
    When an anonymous client reads "/..%2f..%2fpackage.json"
    Then the answer has status 404

  Scenario: A setup administrator that is not a superuser cannot sign in
    When the setup signs in with the password "qa-only"
    Then the answer has status 401
    And the error contains "the sign-in failed"

  Scenario: A member of a role with CREATEROLE cannot sign in
    When the member signs in with the password "qa-only"
    Then the answer has status 401
    And the error contains "the sign-in failed"

  Scenario: A login that the admin created and that gets pg_monitor does not lock the admin out
    Given the admin creates the login "watched" with the roles "reader_log" and "reader_structure"
    And the setup administrator grants "pg_monitor" to the login "watched"
    When the admin reads "/api/logins"
    Then the answer has status 200

  Scenario: A member of pg_monitor cannot sign in
    When the monitor signs in with the password "qa-only"
    Then the answer has status 401
    And the error contains "the sign-in failed"

  Scenario: A login with a control character is refused before the sign-in limit
    When a client signs in 12 times as the reader with a NUL and the password "qa-only"
    Then each answer has status 400 and contains "without control characters"

  Scenario: Parallel wrong passwords cannot pass the sign-in limit
    When a client signs in 15 times as the reader with a wrong password
    And the reader signs in with the password "qa-only"
    Then the answer has status 429

  Scenario: The administrator changes the roles of a login, then removes it
    Given the admin creates the login "editor" with the roles "reader_log" and "reader_structure"
    When the admin sets the roles of the login "editor" to "writer_log"
    Then the answer has status 200
    And the login "editor" has the role "writer_log" only
    When the admin removes the login "editor"
    Then the answer has status 200
    And the login "editor" does not exist

  Scenario: A login with writer_profile saves its profile and reads it back
    Given the operator signs in
    When the operator saves the profile name "Ada", title "Analyst" and email "ada@example.com"
    Then the answer has status 200
    And the operator reads its profile: "Ada", "Analyst" and "ada@example.com"

  Scenario: A projection lists an upsert of its trigger as an insert and an update
    Given the operator signs in
    When the operator reads "/api/projection?name=login_profiles"
    Then the trigger "on_login_profile_saved" has the actions "insert" and "update"

  Scenario: A login without writer_profile cannot save a profile
    Given the reader signs in
    When the reader saves the profile name "Ada", title "" and email ""
    Then the answer has status 403

  Scenario: A login with CREATEROLE has no profile
    Given the admin signs in
    When the admin saves the profile name "Ada", title "" and email ""
    Then the answer has status 501

  Scenario: The administrator cannot set its own password on the Logins screen
    Given the admin signs in
    When the admin sets a generated password for its own login
    Then the answer has status 400
    And the error contains "on the Profile"

  Scenario: A role from two grantors shows once
    Given the admin creates the login "twice" with the roles "reader_log" and "reader_structure"
    And the setup administrator grants "reader_log" to the login "twice"
    Then the login "twice" has the roles "reader_log" and "reader_structure"

  Scenario: A revoke of a grant from another grantor fails, and the role stays
    Given the admin creates the login "kept" with the roles "reader_log" and "reader_structure"
    And the setup administrator grants "writer_log" to the login "kept"
    When the admin sets the roles of the login "kept" to "reader_log"
    Then the answer has status 400
    And the error contains "eventlog_admin granted it"
    And the login "kept" still has the roles "reader_log" and "writer_log"

  Scenario: The portal accepts only a generated password
    Given the admin creates the login "weak" with the roles "reader_log" and "reader_structure"
    When the admin sets a password of 8 characters for the login "weak"
    Then the answer has status 400
    And the error contains "generated"

  Scenario: The reads of the screens answer with their rows
    Given the operator signs in
    And the operator appends 3 events of aggregate "order" with root "r1"
    When the operator reads the roots of aggregate "order"
    Then the answer has 1 rows
    When the operator reads the timeline of aggregate "order" and root "r1"
    Then the answer has 3 rows
    When the operator reads "/api/dead-letters?sort=root&descending=true"
    Then the answer has status 200
    When the operator reads "/api/overview"
    Then each part of the answer has data

  Scenario: The roots come in keyset pages, in root order
    Given the operator signs in
    And the operator appends one event of aggregate "order" for each of the roots "r3, r1, r2"
    When the operator reads the roots of aggregate "order", 2 at a time
    Then the roots are "r1, r2", and a next page exists
    When the operator reads the roots of aggregate "order", 2 at a time, after root "r2"
    Then the roots are "r3", and no next page exists

  Scenario: A part of the overview that the login cannot read shows its error
    Given the reader signs in
    When the reader reads "/api/overview"
    Then the answer has status 200
    And each part of the answer has an error

  Scenario: A wrong current password is an error, and the session stays
    Given the admin creates the login "forgetful" with the roles "reader_log" and "reader_structure"
    And the login "forgetful" signs in with its password
    When the login "forgetful" changes its password with a wrong current password
    Then the answer has status 403
    When the login "forgetful" reads "/api/session"
    Then the answer has status 200

  Scenario: A login that gets CREATEROLE after its sign-in is signed out
    Given the admin creates the login "promoted" with the roles "reader_log" and "reader_structure"
    And the login "promoted" signs in with its password
    When the setup administrator gives CREATEROLE to the login "promoted"
    And the login "promoted" reads "/api/contracts"
    Then the answer has status 401
    And the error contains "the session ended"
