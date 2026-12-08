#!/bin/sh
# Runs once, when the Postgres volume is first created (docker-entrypoint-initdb.d).
# Same roles as apps/api/scripts/db-setup.ts:
#   payledger_owner  owns the schema, runs migrations
#   payledger_app    what the API connects as: no DDL, no UPDATE/DELETE on ledger tables
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE ROLE payledger_owner LOGIN PASSWORD '${PAYLEDGER_OWNER_PASSWORD}';
CREATE ROLE payledger_app LOGIN PASSWORD '${PAYLEDGER_APP_PASSWORD}';
CREATE DATABASE payledger OWNER payledger_owner;
GRANT CONNECT ON DATABASE payledger TO payledger_app;
SQL
