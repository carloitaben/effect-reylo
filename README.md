# effect + reylo

Write SQL with [reylo](https://github.com/colinhacks/reylo), run it with [Effect](https://effect.website/), migrate with [dbmate](https://github.com/amacneil/dbmate).

| Piece              | Role                                                       |
| ------------------ | ---------------------------------------------------------- |
| reylo              | `.sql` files typed from the live dev db                    |
| Effect `SqlClient` | runs the queries, transactions, tracing                    |
| dbmate             | applies migrations                                         |
| sqldef             | diffs `db/schema.sql` against the migrations to write them |

Needs on PATH: `dbmate` (a devDependency) and [`sqlite3def`](https://github.com/sqldef/sqldef/releases).

## Workflow

```sh
pnpm db:reset            # recreate dev db, migrate, seed
pnpm typecheck           # tsc --noEmit --runExternalCode (reylo needs the migrated db)
pnpm start
```

Change the schema:

1. Edit `db/schema.sql` (desired state).
2. `pnpm db diff add_thing` writes `db/migrations/<ts>_add_thing.sql` with `up` and `down`.
3. Review it, then `pnpm db:up` (or `pnpm dbmate up`).
4. `pnpm db check` fails if `schema.sql` is ahead of the migrations (use in CI).

`pnpm db` is an Effect CLI with `check`, `diff <name>`, and `seed` subcommands. `pnpm db:diff`, `pnpm db:check`, and `pnpm db:seed` are shorthands for those.

Layout:

- `src/db/Reylo.ts`: `Reylo.run(query, params)` runs a reylo query on the ambient `SqlClient`; `TracingLive` turns reylo's `reylo:query` channel into Effect spans nested under the caller's span.
- `src/db/Database.ts`: the SQLite client layer.
- `src/<vertical>/queries/*.sql` + `src/<vertical>/<Vertical>.ts`: queries and the Effect functions over them.
- `db/cli.ts`: the Effect CLI behind `pnpm db`; `seed` runs the dev fixtures through the app's own queries in one transaction, `diff` and `check` shell out to `dbmate` and `sqlite3def`.

`DATABASE_URL` (in `.env`) is the single source: dbmate migrates it, reylo types against it, the app opens it.

## Upgrading to Postgres

Not tried yet. This is the checklist, roughly in order. Items marked **verify** are guesses from reading the sources.

### Unchanged

`src/users/*`, `src/main.ts`, the `seed` command in `db/cli.ts`, `ConsoleTracer`, and the reylo tracing bridge. The app code only sees `SqlClient` and `Reylo.run`.

### 1. A Postgres to run against

Reylo prepares queries against a live dev db, so Postgres has to be running for `typecheck`, not just at runtime. Add a `compose.yaml` with `postgres:17` and a published port. CI needs a service container for `typecheck` too.

### 2. `DATABASE_URL`

```sh
DATABASE_URL=postgres://postgres:postgres@localhost:5432/app?sslmode=disable
```

Still one URL for all three tools: dbmate, reylo (reads `postgres://`), and the app.

### 3. Deps

- Remove `@effect/sql-sqlite-node`.
- Add `@effect/sql-pg` (4.1.x, same as `effect`).

### 4. `src/db/Database.ts`

```ts
import { PgClient } from "@effect/sql-pg"
import * as Config from "effect/Config"

export const layer = PgClient.layerConfig({
  url: Config.Redacted("DATABASE_URL"),
})
```

### 5. `src/db/Reylo.ts`

- `AnyQuery`: `Query<any, any, Cardinality, "sqlite", any>` becomes `"postgres"` (or reylo's `Dialect` to stay generic).
- The client shape handed to reylo. Today it is `{ unsafe(text, values) }`. On Postgres reylo checks `query(text, values) -> { rows }` before `unsafe(...)`, and decodes values itself assuming the driver's raw output. **verify**: Effect's pg driver may already parse `int8`, `numeric`, `timestamptz`, `json`. If values come back wrong (strings vs numbers, `Date` vs string), either adapt to the `query()` shape with the driver's type parsers set to raw text, or compare against what reylo's `decode.ts` expects.
- `TracingLive` needs no change; `db.system.name` comes from `query.dialect`.

### 6. Schema and queries

- Rewrite `db/schema.sql` in Postgres types: `integer primary key` becomes `bigint generated always as identity primary key` (or `serial`), drop `strict`, use `timestamptz`, enums, and `check` constraints. Reylo turns enums and `check (x in (...))` into TS unions.
- Existing `.sql` queries mostly work: `:name` params, `returning`, `::int` casts are native on Postgres (reylo's SQLite `::` to `CAST` rewrite is not needed).
- Start the migrations over: delete `db/migrations/*` and baseline from the new `schema.sql` (the SQLite migrations don't apply to Postgres).

### 7. `db/cli.ts`

Same approach, different tool and scratch db:

- `sqlite3def` becomes `psqldef` (same flags: `--dry-run`, `--export`, `--enable-drop`, `--file`; config `skip_tables` should carry over). **verify** the dry-run output format, the `BEGIN;`/`COMMIT;`/comment filtering relies on it.
- The scratch db is a temp _database_ instead of a temp file: create one in `prepareScratch` and release it with a scoped finalizer (instead of the shell `trap`), then point `DATABASE_URL` at it for `dbmate up`.
- If psqldef's output or safety is not enough, `pg-schema-diff` (lock-safe changes) can replace the diffing step; it prints SQL, so the `up`/`down` file writing stays as is.

### 8. `db:reset`

`rm -f db/dev.db*` becomes `dbmate drop && dbmate up` (dbmate creates the database on `up`). Then seed.

### 9. Smaller things

- `PgClient` is a pool, so `sql.withTransaction` reserves a connection; the seed and any transactional code work as is.
- Postgres has no `PRAGMA`/WAL concerns; the SQLite client's single-connection serialization goes away.
- Reylo's type-check (`--runExternalCode`) hits the dev db on every run; keep the dev db migrated, or point `DATABASE_URL` at a throwaway one in CI.
