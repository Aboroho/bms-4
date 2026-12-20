# Architecture checker fixtures

`.ts.txt` files are copied to a temporary tree as `.ts` by
`tests/unit/architecture-checker.test.ts` and fed to
`scripts/check-architecture.mjs --root`. Keeping the extension `.txt` means
typecheck, eslint and the production build never see these intentionally
violating files.

- `good/` must produce zero violations.
- `bad/` must produce at least one violation for every rule R1–R9.
