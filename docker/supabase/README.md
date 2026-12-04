## Supabase project files

Schema and seed for the VMflow database, used by the Docker stack in [`../`](../README.md):

- `migrations/*.sql` — loaded in order on the first boot of the `db` container (each one is mounted in `docker-compose.yml`). On an existing database, apply new ones by hand with `psql -U supabase_admin`.
- `seed/vmflow-bootstrap.sql` — idempotent extras (storage bucket, policies, realtime publication), run by the one-shot `bootstrap` service on every `docker compose up`.
- `config.toml` — Supabase CLI config, only for running the stack with `supabase start` instead of Docker Compose.

To run the backend, follow [docker/README.md](../README.md).
