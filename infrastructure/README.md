# PostgreSQL and Redis services

This directory owns only the independently managed data services. The application
has its own Dockerfile and Compose files and receives service connection URLs as
runtime configuration; it does not load these files or start, stop, or configure
PostgreSQL/Redis.

## Pinned images

- PostgreSQL: `postgres:19.0-bookworm`
- Redis: `redis:8.12.2-trixie`

These are exact upstream tags (not `latest`). Verify and review a newer stable
patch tag before changing either image. The infrastructure images are published
images, so there is no custom service image to build: pull them with `docker
compose pull`. Build the application separately from the repository root with
`docker build -t shoes-bags-bms-app:local .`.

PostgreSQL 19 stores its data below `/var/lib/postgresql`; the named volume in
`compose.yaml` is mounted at that parent directory. Redis is a disposable,
password-protected cache: it has no data volume, persistence is disabled, and
its memory limit/eviction policy are configurable.

## Credentials and environment selection

Create local service environment files from the templates:

```bash
cp infrastructure/env.dev.example infrastructure/env.dev
cp infrastructure/env.prod.example infrastructure/env.prod
chmod 600 infrastructure/env.dev infrastructure/env.prod
```

Fill in unique, strong `POSTGRES_PASSWORD` and `REDIS_PASSWORD` values in each
file. Generate URL-safe values with `openssl rand -hex 32`. The actual
`infrastructure/env.dev` and `infrastructure/env.prod` files are ignored by Git;
never commit real credentials. Compose commands below explicitly select one of
those files with `--env-file`, so service credentials/configuration come from the
chosen environment, not from the application's `.env`.

Use a different Compose project for development and production. This keeps the
named database volumes separate. `BACKEND_NETWORK_NAME` in each file likewise
selects the private Docker network that an independently deployed app container
may join. The app receives only its own database/cache connection URLs and the
network name; it does not need this directory.

## Pull, start, stop, and restart

Validate the interpolated Compose configuration and pull the pinned images:

```bash
docker compose --project-name bms-infra-dev \
  --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml config --quiet

docker compose --project-name bms-infra-dev \
  --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml pull
```

No database connection is made by `config` or `pull`. Start both services, or
start only the service you need:

```bash
docker compose --project-name bms-infra-dev \
  --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml up -d postgres redis

docker compose --project-name bms-infra-dev \
  --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml ps
```

The base file publishes no host ports. Services are reachable to containers
attached to the configured private Docker network as `postgres:5432` and
`redis:6379`. The app Compose configuration is separate; supply container-side
`APP_DATABASE_URL` / `APP_REDIS_URL` values and set its `APP_BACKEND_NETWORK` to
the same network name as `BACKEND_NETWORK_NAME` here. A host-run app instead
uses its own `DATABASE_URL` / `REDIS_URL` and the optional port overlay below.

Use the same project, env file, and Compose file for routine operations:

```bash
# Follow logs for one or both services
docker compose --project-name bms-infra-dev --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml logs -f postgres redis

# Stop without deleting containers or database data
docker compose --project-name bms-infra-dev --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml stop postgres redis

# Start stopped containers; restart running containers
docker compose --project-name bms-infra-dev --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml start postgres redis
docker compose --project-name bms-infra-dev --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml restart postgres redis

# Remove containers and the project network; named database volume is retained
docker compose --project-name bms-infra-dev --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml down
```

For production, substitute project name `bms-infra-prod` and env file
`infrastructure/env.prod` in each command. After changing a pinned image tag, run
`pull`, then `up -d` to recreate that service. Back up PostgreSQL and follow the
PostgreSQL major-version upgrade procedure before changing its major version.

## Optional host port exposure

Use the separate override only when a host process or administration tool must
connect through published ports. By default it binds to loopback, not the public
network:

```bash
docker compose --project-name bms-infra-dev \
  --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml \
  -f infrastructure/compose.ports.yaml up -d postgres redis
```

`POSTGRES_BIND_ADDRESS` / `POSTGRES_PORT` and `REDIS_BIND_ADDRESS` /
`REDIS_PORT` are read from the selected infrastructure env file. Configure the
application's host-side URLs to use the same address/ports and credentials. To
revoke host publishing, apply the base file without the override; Compose
recreates the containers without published ports:

```bash
docker compose --project-name bms-infra-dev \
  --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml up -d --force-recreate postgres redis
```

Do not publish database ports to an untrusted/public interface. If access from
another machine is unavoidable, bind to a private address, restrict it with a
firewall/VPN, and use an appropriately secured connection. Prefer the private
Docker network for co-located containers.

## PostgreSQL databases, roles, and permissions

On first initialization of an empty PostgreSQL volume, the official image creates
`POSTGRES_DB` and `POSTGRES_USER`; that initial user is a database superuser.
Use it only for administration. For a fresh application database, connect to
the maintenance database with the admin user:

```bash
docker compose --project-name bms-infra-dev --env-file infrastructure/env.dev \
  -f infrastructure/compose.yaml exec postgres \
  sh -c 'exec psql --username="$POSTGRES_USER" --dbname=postgres'
```

At the `psql` prompt, create a non-superuser app role and make it owner of the
application database/schema before the app's migration step:

```sql
CREATE ROLE bms_app LOGIN PASSWORD '<new URL-safe secret>';
ALTER DATABASE bms OWNER TO bms_app;
\connect bms
ALTER SCHEMA public OWNER TO bms_app;
ALTER ROLE bms_app CREATEDB; -- development only: migrate dev needs a shadow database
```

`CREATEDB` is only for the disposable development environment so Prisma can make
a shadow database. Do not grant it to the production app role; revoke it with
`ALTER ROLE bms_app NOCREATEDB` before production use.

For an additional isolated database, create its role and database together:

```sql
CREATE ROLE reports_app LOGIN PASSWORD '<different URL-safe secret>';
CREATE DATABASE reports OWNER reports_app;
```

Database owners can apply the app's schema migrations. For a read-only operator,
grant only the needed access instead of using a superuser:

```sql
CREATE ROLE bms_readonly LOGIN PASSWORD '<different URL-safe secret>';
GRANT CONNECT ON DATABASE bms TO bms_readonly;
\connect bms
GRANT USAGE ON SCHEMA public TO bms_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO bms_readonly;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO bms_readonly;
ALTER DEFAULT PRIVILEGES FOR ROLE bms_app IN SCHEMA public
  GRANT SELECT ON TABLES TO bms_readonly;
ALTER DEFAULT PRIVILEGES FOR ROLE bms_app IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO bms_readonly;
```

Rotate a database password with `ALTER ROLE bms_app PASSWORD '<new secret>';`,
then update the application's `DATABASE_URL` (or `APP_DATABASE_URL`) and restart
the app. Keep separate admin and application credentials; never put the
PostgreSQL superuser password in the application URL.

**Deleting a database is destructive.** Back it up, stop applications using it,
and connect to `postgres` (not the database being removed). Review the exact name
before running:

```sql
DROP DATABASE bms WITH (FORCE);
```

`WITH (FORCE)` disconnects active sessions where possible; it does not replace a
backup. Do not drop `postgres`, `template0`, or `template1`. Stopping the stack
or running `down` retains the database volume. `down -v` deletes the volume and
all databases in it; use that only when intentional and backed up.

## Redis password and cache access

Redis requires `REDIS_PASSWORD` from the selected infrastructure env file. The
server uses password authentication for the default ACL user, limits memory to
`REDIS_MAXMEMORY` (256 MB by default), evicts with `allkeys-lru`, and disables
RDB/AOF persistence. The application URL must include the password, e.g. in its
own runtime environment as `REDIS_URL` or `APP_REDIS_URL`. Redis holds only
rebuildable cache entries; never use it as durable business storage.

To rotate the password, update `REDIS_PASSWORD` and the app's Redis URL together,
then recreate Redis and restart the app. Do not expose the Redis port publicly.
