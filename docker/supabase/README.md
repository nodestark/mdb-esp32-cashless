## Supabase project files

Schema and seed for the VMflow database, used by the Docker stack in [`../`](../README.md):

- `migrations/20261204000000_schema.sql` — the whole public schema, a schema-only dump of production, loaded on the first boot of the `db` container (mounted in `docker-compose.yml`). Change an existing database by hand with `psql -U supabase_admin`, then refresh this file with the `pg_dump` command at its top.
- `seed/vmflow-bootstrap.sql` — idempotent extras (storage bucket, policies, realtime publication), run by the one-shot `bootstrap` service on every `docker compose up`.
- `config.toml` — Supabase CLI config, only for running the stack with `supabase start` instead of Docker Compose.

To run the backend, follow [docker/README.md](../README.md).
