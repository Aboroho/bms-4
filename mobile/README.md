# ROMS Mobile

Standalone Expo React Native client for the ROMS business system. It talks to
the documented HTTP API (`API.md` at the repository root) only — no database
access, no shared code with the Next.js web app, and no invented endpoints.
Backend authorization is authoritative: every screen hides actions the signed-in
user's permissions (`me` response) do not grant, and the server still enforces
them.

## Stack

- **Expo SDK 58** + **Expo Router** (file-based navigation: bottom tabs + root stack)
- **TypeScript (strict)**
- **NativeWind 4** (Tailwind 3.4) + a React Native Reusables–style shadcn kit in `src/components/ui/`
- **TanStack Query** for all server state (cache, invalidation, pagination, dedupe)
- **Zod** + **React Hook Form** for forms (mirrors the web `schemas.ts` rules)
- **Zustand** for client state (auth session, active store, UI)
- **FlashList**-compatible lists (`FlatList` with `keyExtractor`/memoized rows where lists are static; heavy lists use lightweight render items)
- **Lucide React Native** icons, **Expo SecureStore** for the session token

## Project layout

```
mobile/
  src/
    app/                 # routes (Expo Router)
      (tabs)/            # Home, Orders, Products, Inventory, More
      orders|products|inventory|transfers|purchases|customers|
      suppliers|payments|admin|settings/ … detail & form screens
    api/                 # transport: fetch client, token storage, API types
    features/            # per-module query/mutation hooks + form components
    components/ui/       # primitives, inputs, overlays (shadcn-style)
    components/shared/   # states, layout, controls, pickers, guards
    lib/                 # config, money, dates, permissions, status, geo
    store/               # Zustand: auth session, active store, UI
    query/               # TanStack Query client
```

## Environment

Copy `.env.example` to `.env` and set the backend origin:

| Variable | Meaning |
| --- | --- |
| `EXPO_PUBLIC_API_URL` | Backend origin **without** `/api`, no trailing slash (e.g. `http://10.0.2.2:3000`). Inlined at bundle time. |

There are no secrets in the app: the session token is obtained by sign-in and
stored in **Expo SecureStore** (Keychain/Keystore), sent as
`Authorization: Bearer <token>`.

## Install

```bash
cd mobile
npm install            # or: npm ci
```

## Run

```bash
# Type check
npx tsc --noEmit

# Start the Metro dev server
npx expo start

# Android emulator (uses .env → http://10.0.2.2:3000 by default)
npx expo start --android

# iOS simulator (set EXPO_PUBLIC_API_URL=http://localhost:3000 first)
npx expo start --ios

# Physical device: set EXPO_PUBLIC_API_URL to a URL the phone can reach
# (same LAN IP or staging host), then scan the QR with Expo Go.
npx expo start --dev-client
```

Production bundle check (no dev server needed):

```bash
EXPO_OFFLINE=1 npx expo export --platform android
```

## Production build

```bash
# EAS (recommended)
npm install -g eas-cli
eas build -p android --profile production
eas build -p ios --profile production

# Or local prebuild + native build
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
```

Set `EXPO_PUBLIC_API_URL` to the production API origin for the build (`.env`
or EAS `env`). The Android package is `com.roms.mobile`.

## Modules

| Area | Screens |
| --- | --- |
| Auth | Sign-in, forced password change, change password, sign-out |
| Dashboard | Counts, warnings, recent orders, store summary |
| Orders | List (status/flag/courier/settlement filters), detail (status timeline, courier panel, lines, returns/refunds, history), create, edit, exchange, cancel, bulk actions |
| Products | List (status/type/stock filters), detail (variants, per-store balances, movements, cost sheet, archive), create, edit (attribute matrix, image upload) |
| Inventory | Store-scoped overview, variant movements, adjustments ledger + detail, create adjustment |
| Transfers | List, detail (send/receive/cancel with version checks), create, edit |
| Purchases | List, detail (receipts, receive with over-receipt reason), create, edit, receive |
| Customers | List, detail (addresses, recent orders), create, edit, archive/restore/delete |
| Suppliers | List, detail (recent purchases), create, edit, archive/delete |
| Returns | List across orders; per-order start return, receive goods, exchanges |
| Payments | Batch list (quick filters, summary), detail (allocate/unallocate/match/verify), record batch |
| Reports | Catalogue, run (presets + filters), headline cards, rows/totals, CSV/XLSX/PDF export queue + download |
| Notifications | List, mark read, mark all, deep links |
| Activity | Paginated audit trail |
| Admin | Users (create/edit/reset password), roles (permission grants, version-checked), employees |
| Settings | General, catalogue (categories/brands/attributes), courier accounts & webhook events |
| Profile | Role, permission chips, active-store switcher, change password |

Navigation: 5 bottom tabs (Home, Orders, Products, Inventory, More) with a root
stack for detail/form screens; bottom sheets for filters, pickers and quick
actions; confirmation dialogs for destructive operations.

## API coverage

All reads go through `GET /api/v1/queries/{operation}` and all mutations through
`POST /api/v1/actions/{action}` exactly as documented in `API.md`, plus the
documented non-versioned routes: sign-in/sign-out, `POST /api/uploads` (product
images), `GET /api/reports/export`-family download links, and courier status.
Money is handled as decimal strings end-to-end (no float arithmetic); dates
follow the business timezone conventions of the API (`YYYY-MM-DD` inputs,
ISO-8601 UTC outputs).

## Documented API limitations

- **No static API keys / OAuth client credentials** — the app uses Better Auth
  session tokens (7 days) like any other client; password changes revoke them.
- **Store scope**: bearer clients have no `bms_store` cookie, so every
  store-aware call passes an explicit `storeId`/`store` selector; `all` is
  administrator-only. Some directory/customer/payment data is business-wide by
  design and ignores the selector.
- **No push notifications** — notifications are polled from the query API;
  there is no push channel in the contract.
- **No real-time updates** — lists refresh via pull-to-refresh, refetch
  intervals and query invalidation after mutations.
- **Exports** are queued server-side (`reports/queue-export`) and downloaded
  through the documented token URL; large files need the backend worker.
- **Courier booking/tracking** follows the documented action set (book, manual
  tracking, cancel, sync, webhook retry, demo tick); no direct courier APIs.
- **403/409/422 semantics** are surfaced as-is (permission denied, re-read and
  reconcile, field errors); the app never retries unsafe operations
  automatically.

## Verification

```bash
npx tsc --noEmit                              # strict type check
EXPO_OFFLINE=1 npx expo export --platform android   # production bundle
```
