# Docker deployment (Dokploy)

How this application is deployed with Docker Compose — what runs where, how
the container reaches PostgreSQL, how media storage persists, and how to
verify everything. Read this before the first Dokploy deploy or when
changing anything deployment-related.

## Architecture: one application, external services

This repository is a **single Next.js application** (modular monolith). There
is no separate frontend/backend split and **no backend container**:

- **`app`** — the only long-running service. One Next.js server handles the
  UI, API routes, server actions, authentication, business logic, Prisma
  access and integrations. It listens on container port **3000**.
- **PostgreSQL** — external, independently deployed and managed (for example
  as a Dokploy PostgreSQL service on the same host). The app reaches it only
  through `APP_DATABASE_URL` → runtime `DATABASE_URL`. No database container
  is declared in these Compose files, and none should be added.
- **Redis** — optional and external. The cache is bypassed unless
  `CACHE_ENABLED=true` and `APP_REDIS_URL` are set; the app boots and serves
  from PostgreSQL with Redis absent (see the cache contract in the root
  `README.md`).
- **`maintenance`** — a one-shot utility image (the app runtime plus the
  Prisma CLI/tsx) behind the `maintenance` Compose profile. It is **not**
  started by `docker compose up`; run it explicitly for migrations and the
  first-admin seed. Bootstrap secrets (`SEED_*`) exist only here, never in
  the long-running app container. Container startup never runs migrations or
  seeds automatically.
- **Media storage** — the named volume `bms_uploads` mounted at
  `/app/storage` (`UPLOAD_DIR=/app/storage`, fixed in Compose). See
  [Persistent storage](#persistent-storage-bms_uploads--appstorage).

`compose.dev.yaml` follows the same principle for local development: one
dev service (`app-dev`, source bind mounts, dev volumes) against the same
external PostgreSQL/optional Redis. Development-only mounts and commands
never appear in `compose.yaml`.

## Networking

**No pre-created network is required.** Neither Compose file declares an
external network. Compose creates and manages the project network
(`<project>_default`) and attaches the services to it automatically. This is
deliberate: the previous configuration assumed a pre-existing external
network with a fixed name and failed anywhere that network did not already
exist ("could not find a network matching network mode …: network not
found"). Do not reintroduce an external-network dependency or a hardcoded
network name.

### How the app reaches PostgreSQL

The database hostname in `APP_DATABASE_URL` must resolve **from inside the
app container**. Supported setups, in order of preference:

1. **Host-published PostgreSQL port** — if PostgreSQL publishes a port on
   the Docker host (the usual Dokploy PostgreSQL setup when a host port is
   assigned), use `host.docker.internal` in the URL. Both Compose files map
   it to the host gateway (`extra_hosts: host.docker.internal:host-gateway`):

   ```dotenv
   APP_DATABASE_URL="postgresql://bms_app:<password>@host.docker.internal:5432/bms?schema=public"
   ```

   Replace `5432` with the port actually published on the host if it differs.

2. **Reachable private IP or hostname** — a LAN/VPN IP, a cloud-managed
   PostgreSQL endpoint, or any DNS name resolvable from the host works
   unchanged, e.g. `postgresql://…@10.0.4.21:5432/bms?schema=public`.

3. **Shared container network (only if you verified it exists)** — if the
   PostgreSQL *container* does not publish a host port and you want to
   address it by container name, attach the app to that container's actual
   network with a Compose override. First verify the network really exists
   and find PostgreSQL's name on it:

   ```bash
   docker network ls
   docker inspect <postgres-container> --format '{{json .NetworkSettings.Networks}}'
   ```

   Then create a local override file (not committed) next to `compose.yaml`:

   ```yaml
   # compose.network-override.yaml — merge with:
   #   docker compose -f compose.yaml -f compose.network-override.yaml up -d app
   services:
     app:
       networks:
         - pgnet
   networks:
     pgnet:
       external: true
       name: <the-verified-existing-network-name>
   ```

   Replace the placeholder with the name you just verified — never guess one.
   The same applies to `maintenance` if you run it with the override.

Whichever option you choose, verify reachability from inside the container
before declaring the deploy healthy (see [Verification](#verification)).

### Dokploy reverse proxy and ports

The image `EXPOSE`s and listens on **container port 3000**. `compose.yaml`
publishes it on the host:

```yaml
ports:
  - "${APP_BIND_ADDRESS:-0.0.0.0}:${APP_PORT:-3000}:3000"
```

- In Dokploy, create the domain for this Compose application pointing at
  service **`app`**, container port **3000** (the published host port is
  `APP_PORT`, default `3000`, so the default mapping works as-is).
- `APP_BIND_ADDRESS=127.0.0.1` keeps the published port host-local when the
  reverse proxy runs on the same host; leave `0.0.0.0` only when the port
  must be reachable beyond the host.
- Set `PUBLIC_BASE_URL` (and `BETTER_AUTH_URL` if it differs) to the public
  HTTPS origin of the deployment — auth callbacks and courier/Meta webhook
  URLs are built from it.

## Environment variables

Set these in Dokploy's environment settings for the application (never as
build arguments — all secrets are runtime-only; the image build uses
placeholder URLs that carry no credentials).

Required (Compose fails fast with a clear message when missing):

| Variable | Purpose |
|---|---|
| `APP_DATABASE_URL` | PostgreSQL connection URL (mapped to runtime `DATABASE_URL`). Password must be URL-encoded. Hostname rules: see [Networking](#networking). |
| `BETTER_AUTH_SECRET` | Session/auth signing secret (`openssl rand -base64 32`). |

Set at first production (see root `README.md` for the full list):
`BETTER_AUTH_URL` / `PUBLIC_BASE_URL`,
`ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY`, `COURIER_CREDENTIALS_ENCRYPTION_KEY`,
`MEDIA_CRON_SECRET`, and the `SEED_*` bootstrap values (maintenance only).

Optional / deployment-shaped:

| Variable | Default | Purpose |
|---|---|---|
| `APP_REDIS_URL` | empty | Redis URL → runtime `REDIS_URL`. Only needed with `CACHE_ENABLED=true`. |
| `APP_PORT` | `3000` | Host port the container port 3000 is published on. |
| `APP_BIND_ADDRESS` | `0.0.0.0` | Host address to publish on (`127.0.0.1` = host-local only). |
| `NEXT_BUILD_CPUS` | empty | Build-only parallelism cap (build arg, never runtime). |

Removed: the former backend-network variable no longer exists — no
variable selects a Docker network, and no pre-created network is assumed.
Older deployments may still define it in their environment; it is simply no
longer read and can be deleted. Every other variable is documented in
[`.env.example`](../../.env.example).

## Persistent storage (`bms_uploads` → `/app/storage`)

All uploads/media live in the named volume **`bms_uploads`** mounted at
`/app/storage`. This identity is load-bearing:

- Keep the volume key exactly `bms_uploads` and the mount exactly
  `/app/storage`, with `UPLOAD_DIR=/app/storage` fixed by Compose. Do not
  add an explicit `name:` to the volume declaration: Compose prefixes the
  key with the project name, and the existing production volume must keep
  resolving under that same name — renaming would point the app at an empty
  volume and hide the existing media.
- The image creates `/app/storage` owned by the runtime user
  (`nextjs`, UID/GID 1001) and Docker initializes a fresh named volume from
  that directory, so first boot on an empty volume is writable without
  running as root.
- **Never** run `docker compose down -v`, `docker volume prune`, or any
  volume deletion/rename against this stack. Container recreation and
  redeploys (`docker compose up -d`, Dokploy redeploy) preserve the volume
  and its contents by design.

Find the actual volume name for the running project:

```bash
docker volume ls --filter name=bms_uploads
docker volume inspect <project>_bms_uploads
```

Backup / restore (stop writes first, or accept a crash-consistent snapshot):

```bash
VOL=$(docker volume ls -q --filter name=bms_uploads | head -1)
docker run --rm -v "$VOL":/data -v "$PWD/backups":/backup alpine \
  tar czf "/backup/bms-storage-$(date +%F).tgz" -C /data
```

## Maintenance service (migrations & first seed)

One-shot commands — apply schema steps explicitly, never on app startup:

```bash
docker compose build app
docker compose --profile maintenance run --rm maintenance npm run db:migrate
docker compose --profile maintenance run --rm maintenance npm run db:seed:prod  # first bootstrap only
docker compose up -d app
```

`maintenance` uses the same `APP_DATABASE_URL` and database reachability as
`app`, needs no extra network, and is the only service that receives the
`SEED_*` bootstrap values. After the first successful seed, remove
`SEED_ADMIN_PASSWORD` (and the other `SEED_*` values) from the deployment
environment. Follow
[data-preserving-upgrades.md](data-preserving-upgrades.md) for migration
safety (back up with `pg_dump` first; forward-only `migrate deploy`).

## Deployment procedure (Dokploy)

1. **PostgreSQL**: provision it externally (Dokploy PostgreSQL service or
   elsewhere) and note a connection URL whose host/port are reachable from
   the app container (see [Networking](#networking)). Create the database
   and the application role the URL authenticates as.
2. **Application**: create a Docker Compose application in Dokploy from this
   repository/branch, Compose file `compose.yaml`.
3. **Environment**: set the [required variables](#environment-variables)
   (at minimum `APP_DATABASE_URL` and `BETTER_AUTH_SECRET`; add the
   first-production set from the root `README.md`). No network variable is
   needed or read anymore.
4. **Domain**: add the domain pointing at service `app`, container port
   `3000`; set `PUBLIC_BASE_URL` to the public HTTPS origin.
5. **First boot**: build and run the maintenance migrations + seed (above),
   then start `app`. Remove `SEED_*` values afterwards.
6. **Verify** (below), then keep the volume backed up on your normal
   schedule.

Subsequent redeploys: pull/build the new revision, run
`maintenance npm run db:migrate`, then roll `app`
(`docker compose up -d app` or Dokploy redeploy). The `bms_uploads` volume
and the database are untouched by redeploys.

## Verification

```bash
# Rendered configuration (validates interpolation; required vars fail loudly
# when unset — provide representative values first):
APP_DATABASE_URL=postgresql://bms_app:secret@host.docker.internal:5432/bms \
BETTER_AUTH_SECRET=<any-value-for-rendering> \
docker compose config

# Only long-running production service is `app`; maintenance stays profiled:
docker compose config --services            # app
docker compose --profile maintenance config --services   # app + maintenance

# Containers, networks, volume:
docker compose ps
docker compose exec app getent hosts host.docker.internal   # if used in the URL
docker volume ls --filter name=bms_uploads

# Database reachability from inside the container (TCP connect to the
# DATABASE_URL host:port the app will use):
docker compose exec app node -e '
const u = new URL(process.env.DATABASE_URL);
const net = require("node:net");
const s = net.connect(Number(u.port || 5432), u.hostname, () => {
  console.log("TCP OK", u.hostname, u.port || 5432); s.end(); process.exit(0);
});
s.setTimeout(5000, () => { console.error("TCP TIMEOUT", u.hostname); process.exit(1); });
s.on("error", (e) => { console.error("TCP FAIL", u.hostname, e.message); process.exit(1); });
'

# App health (any HTTP response — redirect to login is expected pre-auth):
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:${APP_PORT:-3000}/

# Logs:
docker compose logs --tail=100 app
```

Redis-disabled check: with `CACHE_ENABLED=false` (the default) and
`APP_REDIS_URL` unset, `docker compose up -d app` must reach a serving
state and answer HTTP requests — caching is bypassed entirely (the app also
fails open to PostgreSQL when Redis is enabled but unavailable).

## Troubleshooting

- **`network … not found`** — you are running an old Compose revision that
  still declares the external network, or a local override adds one. Use the
  checked-in `compose.yaml` (no external network) and verify any override
  against `docker network ls` first.
- **DNS / connection refused to PostgreSQL** — the hostname in
  `APP_DATABASE_URL` does not resolve or is not listening from inside the
  container. Re-check [Networking](#networking) option 1/2/3 and the
  `getent hosts` probe; confirm the published host port if using
  `host.docker.internal`.
- **Uploads not persisting / empty media after redeploy** — the app is
  pointing at a different volume than before (project renamed, or the
  volume key/`name:` was changed). Compare `docker volume ls` output with
  the pre-deploy state; restore the original volume declaration rather than
  copying files into a new volume.
- **Permission denied writing uploads on a fresh volume** — the image seeds
  fresh volumes with UID/GID 1001 ownership; if a pre-existing volume has
  different ownership, fix it deliberately (one-off root container
  `chown -R 1001:1001 /app/storage` with the app stopped), never by running
  the app as root.
