# Dependency rules

Enforced by `scripts/check-architecture.mjs` (run: `node scripts/check-architecture.mjs`,
CI runs it on every push; fixtures in `tests/fixtures/architecture` are asserted by
`tests/unit/architecture-checker.test.ts`). Import specifiers are **normalized to their
`@/…` alias form** before any rule runs, so relative imports cannot bypass a rule that an
aliased import would trigger.

| Rule | Scope | Requirement |
| --- | --- | --- |
| **R1** cross-feature | `features/<a>` → `features/<b>` | Only the target's public interfaces: `shared`, `server`, `domain/**` (plus `ui/**` and `server/*.actions` for client files). Client files may import `server` **type-only**; value imports of the server barrel must go through server actions. |
| **R2** lib → feature | `src/lib` → `features/**` | Same public-interface requirement as R1. |
| **R2b** app → feature | `src/app` → `features/**` | Presentation and contract layers only: `shared`, `server`, `server/actions`, `server/*.actions`, `ui/**`, `schemas/**`, `domain/**` — never `application/**` or `infrastructure/**`. |
| **R3** feature → app | `features/**` → `src/app` | Forbidden (alias or relative). |
| **R4** domain purity | `features/*/domain/**` | No React/Next/UI libraries, no Prisma values, no `@/lib/db`, no application/infrastructure/server/UI/shared-barrel imports. |
| **R5** UI purity | `features/*/ui/**`, `components/**` (value imports) | No `@/lib/db`, no `@prisma/client` values, no `application/**` or `infrastructure/**` (own feature or via alias), no client value-import of another feature's `server` barrel. |
| **R6** shared barrels | `features/*/shared.ts(x)` | Never value-import server barrels, `server/**`, `@/lib/db`, `@prisma/client`, `application/**` or `infrastructure/**`. |
| **R7** cycles | all of `src/` | No circular runtime dependencies (type-only edges are erased and excluded). |
| **R8** naming | all of `src/` | Kebab-case file names; hooks are `use-*.ts`; no PascalCase file names. |
| **R9** App Router ⇄ database | `src/app/**` | No runtime import of `@/lib/db` or `@prisma/client` (alias **or relative**). Route components load feature read models; `import type` from `@prisma/client` is allowed. |

Tests (`tests/**`) and tooling (`scripts/**`) are exempt from the boundary rules — they
may import anything deliberately. Feature barrels (`server.ts`, `shared.ts`) are
re-export hubs and are excluded from the cycle graph.

The intended flow the rules protect:

```
App Router page → feature query / read model → application layer → database
Client component → UI hooks / local form state → server action → application command → database
```
