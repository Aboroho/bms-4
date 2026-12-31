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
- **`maintenance`** — a standalone one-shot utility image (Prisma CLI/tsx,
  schema/migrations and seed scripts only — building it runs no Next.js
  production build and it contains no app server) behind the `maintenance`
  Compose profile. It is **not**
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

## Production builds do not need a database

`next build` never queries PostgreSQL. Branding/settings (and every other
business read) happen **at runtime only**:

- The database-backed segments — `(auth)`, `(dashboard)` and the Ecommerce
  site admin (`(site)/ecommerce/site/[siteId]`) — declare
  `export const dynamic = 'force-dynamic'` in their layouts, so Next renders
  them per request and does not execute them during static generation.
  (`generateMetadata` in those layouts reads the configured business
  identity from `appSetting` rows — per request, from the live database.)
- The root layout deliberately reads no settings (neutral fallback
  identity), so client/metadata shells stay cheap; the only statically
  prerendered route is `/_not-found`.
- The `DATABASE_URL` seen by the Docker **builder** stage is a placeholder
  (`…@127.0.0.1:5432/bms_build`) for tooling that merely inspects the
  variable (e.g. Prisma client generation). It carries no credentials and,
  after the change above, is never dialed during the build. At **runtime**
  the app reads `DATABASE_URL` exclusively from the container environment
  (Compose maps `APP_DATABASE_URL` → `DATABASE_URL`); there is no localhost
  fallback in code — a missing/invalid URL fails immediately with a clear
  error.
- Migrations remain an explicit maintenance operation
  (`docker compose --profile maintenance run --rm maintenance npm run db:migrate`);
  neither the build nor app startup runs migrations or resets anything.

If a future page/segment reads the database, it belongs to one of the
dynamic segments (or must declare `force-dynamic` itself) — otherwise the
build will start querying PostgreSQL again during prerendering.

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

Production publishes **no host port**. The app listens on `0.0.0.0:3000`
inside its container (the image sets `PORT=3000`/`HOSTNAME=0.0.0.0` and
`EXPOSE`s 3000; `compose.yaml` also declares `expose: ["3000"]`, which only
documents the internal port to other containers/tooling — `expose` does not
publish a host port and is not a substitute for the domain configuration).
Dokploy's reverse proxy handles all public traffic and reaches the
container over Docker's internal networking:

- In Dokploy, create the domain for this Compose application pointing at
  service **`app`**, container port **3000**.
- Do **not** add a `ports:` mapping for `app` in production — binding host
  port 3000 collides with any other service already bound there ("Bind for
  0.0.0.0:3000 failed: port is already allocated", e.g. a legacy Dokploy
  Application service) and bypasses the proxy. If you replace an older
  Application-style service with this Compose service, retire the old one
  (or its domain/port) so the two never compete for the host port.
- Local development is the exception: `compose.dev.yaml` publishes the dev
  server on `${APP_BIND_ADDRESS:-0.0.0.0}:${APP_PORT:-3000}` for host
  access. Those variables are development-only and unused in production.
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
| `APP_PORT` | `3000` | **Development only** (`compose.dev.yaml`): host port the dev server publishes on. Unused in production — no host port is published there. |
| `APP_BIND_ADDRESS` | `0.0.0.0` | **Development only**: host bind address for the dev port. Unused in production. |
| `NEXT_BUILD_CPUS` | empty | Build-only parallelism cap (build arg, never runtime). |
| `MEDIA_PUBLIC_BASE_URL` | empty | Public media domain base URL, e.g. `https://images.example.com/media/public`. Empty disables anonymous public media serving AND public URL generation. See [Public media on a dedicated domain](#public-media-on-a-dedicated-domain). |

Removed: the former backend-network variable no longer exists — no
variable selects a Docker network, and no pre-created network is assumed.
Older deployments may still define it in their environment; it is simply no
longer read and can be deleted. Every other variable is documented in
[`.env.example`](../../.env.example).

## Public media on a dedicated domain

One deployment can serve the BMS app on `bms.example.com` AND anonymous
public images on `images.example.com` — no second application, container,
volume or database is involved. The public images domain routes a path
prefix into the same Next.js app, which answers `GET /media/public/{assetId}`.

Manual one-time configuration:

1. **DNS** — point `images.example.com` at the same server/load balancer as
   `bms.example.com` (Dokploy-managed A record, or a CNAME to the BMS
   domain). With Cloudflare, use DNS-only (grey cloud) or ensure the CDN
   respects the route's short cache policy; either works.
2. **Dokploy domain** — on the EXISTING BMS application add a second domain
   entry: Host `images.example.com`, Path `/media`, HTTPS enabled
   (Let's Encrypt certificate), internal port `3000`, strip-path **OFF**.
   The app must receive the full path `/media/public/{assetId}` — stripping
   the prefix breaks it. Leave the internal path empty and do NOT add manual
   Traefik labels.
3. **Environment** — set `MEDIA_PUBLIC_BASE_URL=https://images.example.com/media/public`
   in the app environment (or root `.env`, see below), then redeploy. An
   empty value (the default) keeps public serving fully disabled; the value
   is validated at startup — a malformed URL fails fast rather than silently
   falling back to the BMS domain.

Compose wiring (already in `compose.yaml` / `compose.dev.yaml`): both files
pass the root `.env` into the container via `env_file` (optional — the
deployment also works when Dokploy injects variables another way) and
forward `MEDIA_PUBLIC_BASE_URL: ${MEDIA_PUBLIC_BASE_URL:-}` explicitly
(explicit `environment:` entries always override env-file values). Never
commit a real `.env`.

Verification (from a machine that can reach the domains):

```bash
# Anonymous public image (expect 200, image/*, public cache headers):
curl -sSI https://images.example.com/media/public/<assetId>

# Same request on the BMS domain must NOT serve the asset (expect 404):
curl -sSI https://bms.example.com/media/public/<assetId>

# Wrong/unknown/private/non-image asset: uniform 404 — never a distinction:
curl -sSI https://images.example.com/media/public/does-not-exist

# Private media routes still require a session (expect redirect/401):
curl -sSI https://bms.example.com/media/some/key.png

# Conditional request round-trip (expect 304):
ETAG=$(curl -sSI https://images.example.com/media/public/<assetId> | awk 'tolower($1)=="etag:"{print $2}' | tr -d '\r')
curl -sSI -H "If-None-Match: $ETAG" https://images.example.com/media/public/<assetId>
```

Publishing assets happens in the Media Manager (asset details → Public
visibility). Revocation (unpublish, trash, purge) takes effect immediately
at the origin; CDN caches keep content for at most five minutes plus
stale-while-revalidate.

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
   `3000` (Dokploy's reverse proxy reaches the container internally —
   production publishes no host port, so retire any legacy Application
   service bound to host port 3000 first); set `PUBLIC_BASE_URL` to the
   public HTTPS origin.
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

# App health from inside the container (production publishes no host port;
# any HTTP response counts — a redirect to login is expected pre-auth):
docker compose exec app node -e "fetch('http://127.0.0.1:3000/').then(r=>console.log('HTTP',r.status)).catch(e=>{console.error(e.message);process.exit(1)})"

# Logs:
docker compose logs --tail=100 app
```

Redis-disabled check: with `CACHE_ENABLED=false` (the default) and
`APP_REDIS_URL` unset, `docker compose up -d app` must reach a serving
state and answer HTTP requests — caching is bypassed entirely (the app also
fails open to PostgreSQL when Redis is enabled but unavailable).

## Troubleshooting

- **`Bind for 0.0.0.0:3000 failed: port is already allocated`** — something
  is still publishing host port 3000: a stale Compose revision, a local
  override with `ports:`, or a legacy Dokploy Application service. The
  production Compose file publishes **no** host port (only `expose:
  ["3000"]`); remove the publishing override and retire the competing
  service, then redeploy.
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
