# Migrations

No migrations are written during development; change `sql/` and initialize a fresh
database instead (ADR A03). QA applies any `.sql` files placed here after
initialization, in lexical order, and checks them with Squawk.
