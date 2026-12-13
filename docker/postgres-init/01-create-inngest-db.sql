-- Runs once, when the postgres service starts on an empty data volume. The
-- image has already created the `agentrail` database (POSTGRES_DB); the
-- self-hosted Inngest server keeps its state in a database of its own.
CREATE DATABASE inngest OWNER agentrail;
