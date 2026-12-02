## Supabase project files

Schema and seed for the VMflow database, used by the Docker stack in [`../`](../README.md):

- `migrations/20260718000000_schema_dump.sql` — loaded on the first boot of the `db` container.
- `seed/vmflow-bootstrap.sql` — idempotent extras (storage bucket, policies, realtime publication), run by the one-shot `bootstrap` service on every `docker compose up`.
- `config.toml` — Supabase CLI config, only for running the stack with `supabase start` instead of Docker Compose.

To run the backend, follow [docker/README.md](../README.md).
