# effect + reylo

> [!NOTE]
> This repository is archived. Reylo now covers both halves directly: [`reylo/effect`](https://reylo.dev/docs/typescript) runs typed queries on Effect's `SqlClient`, and [`reylo migrate`](https://reylo.dev/docs/migrate) writes and applies migrations. The hand-rolled bridge and the dbmate + sqlite3def setup below are no longer needed.

Write SQL with [reylo](https://github.com/reylosql/reylo), run it with [Effect](https://effect.website/), migrate with [dbmate](https://github.com/amacneil/dbmate).

| Piece                 | Role                                               |
| --------------------- | -------------------------------------------------- |
| reylo                 | `.sql` modules typed from the live dev database    |
| Effect `SqlClient`    | runs statements, transactions, tracing             |
| `SqlResolver`         | batches and dedupes concurrent user lookups        |
| dbmate                | applies migrations                                 |
| sqldef (`sqlite3def`) | optional: diffs `db/schema.sql` against migrations |

## Quick start

```sh
pnpm install
pnpm db:reset
pnpm start
pnpm typecheck
pnpm test
```

`db:diff` and `db:check` additionally shell out to `sqlite3def`. Install [sqldef](https://github.com/sqldef/sqldef/releases) when changing the schema.

## Tests

`pnpm test` builds each test's database in memory from `db/schema.sql`, one
fresh database per test. Tests need no reset step and never write `db/dev.db`.
Like `pnpm typecheck`, the reylo Vite plugin reads the migrated dev database
only to type the `.sql` imports.

## 1. SQL first

Queries are ordinary `.sql` files. Reylo analyzes them against the running database and gives each import the exact parameter, row, and cardinality types.

```sql
with input as (
  select :ids::json('{"type":"array","items":{"type":"integer"}}') as ids
)
select id, name, email, bio
from users
where id in (select j.value from input, json_each(input.ids) as j)
order by id
```

The typed JSON parameter becomes `number[]` in TypeScript, and the statement returns an inferred array of row objects.

`db/schema.sql` is the desired schema. Change it, run `pnpm db diff <name>`, review the generated dbmate migration, then `pnpm db:up`. `pnpm db check` is the CI guard when `sqlite3def` is available.

## 2. Schemas and the typed bridge

`src/db/Reylo.ts` owns the only unsafe boundary. `Reylo.run` runs a reylo query on `SqlClient` and keeps reylo's `reylo:query` tracing channel nested under the caller's span.

`Reylo.query` adds schemas around that bridge:

```ts
const createUser = Reylo.query({
  query: insertUser,
  request: CreateUserInput,
  result: User,
})
```

- `request` encodes the call input into the parameters SQL takes.
- `result` decodes the full materialized value.

## 3. Brands and coherent projections

```ts
export const UserId = Schema.Int.pipe(Schema.brand("UserId"))
export type UserId = typeof UserId.Type

export const User = Schema.Struct({
  id: UserId,
  name: Schema.NonEmptyString,
  email: Schema.NullOr(Schema.String),
  bio: Schema.NullOr(Schema.String),
})
export type User = typeof User.Type
```

Every query projects the same full `User`, `bio` included. `Users.get` accepts only `UserId`. A plain `number` is a compile error, and every returned id is decoded through `User` or `Post`.

## 4. Users service and one resolver

`src/users/Users.ts` exposes a `Context.Service` with an `Effect.fn` per operation. Each `Users` layer build creates one `SqlResolver.findById`.

```ts
const findById = SqlResolver.findById({
  Id: UserId,
  Result: User,
  ResultId: (user) => user.id,
  execute: (ids) => Reylo.run(findUsersByIds, { ids: [...ids] }),
})

const get = Effect.fn("Users.get")(function* (id: UserId) {
  return yield* SqlResolver.request(id, findById).pipe(
    Effect.asSome,
    Effect.catchTag("NoSuchElementError", () =>
      Effect.succeed(Option.none<User>()),
    ),
  )
})
```

`NoSuchElementError` becomes `Option.none()`. Schema failures and SQL failures stay in the error channel.

> [!NOTE]
> This example deliberately fetches posts and authors separately to demonstrate `SqlResolver` batching. A SQL `JOIN` would normally be simpler here.

## 5. Posts compose Users

`src/posts/Posts.ts` lists posts, then asks for every post's author concurrently. It does not dedupe author ids itself: the resolver does, so three posts by two authors still run one author query.

```ts
const list = Effect.fn("Posts.list")(function* () {
  const posts = yield* listAllPosts()
  return yield* Effect.forEach(
    posts,
    Effect.fnUntraced(function* (post) {
      const author = yield* users.get(post.userId)

      if (Option.isNone(author)) {
        return yield* new MissingAuthor({
          postId: post.id,
          userId: post.userId,
        })
      }

      return PostWithAuthor.make({
        ...post,
        author: author.value,
      })
    }),
    { concurrency: "unbounded" },
  )
})
```

## 6. Batching, evidence, and tradeoffs

The seed has 3 posts by 2 distinct authors. The posts read is exactly two SQL statements:

1. one `list_posts`.
2. one `find_users_by_ids` with both distinct author ids, even though `Posts.list` calls `users.get` once per post.

The console tracer shows three `Users.get` spans (one per post) but a single author query:

```text
span reylo src/posts/queries/list_posts.sql <- Posts.list [Success]
span reylo src/users/queries/find_users_by_ids.sql <- Users.get [Success]
span Users.get <- Posts.list [Success]
span Users.get <- Posts.list [Success]
span Users.get <- Posts.list [Success]
span Posts.list <- main [Success]
```

The repeated author id is deduped by the resolver.

## Layout

- `src/db/Reylo.ts`: `run` (tracing bridge) and `query` (schema-aware constructor).
- `src/db/Database.ts`: the SQLite client layer.
- `src/users/Users.ts`: `UserId`, `User`, `Users.Service`, the shared resolver.
- `src/posts/Posts.ts`: `Post`, `PostWithAuthor`, `MissingAuthor`, `Posts.Service`.
- `src/<vertical>/queries/*.sql`: typed statements.
- `db/cli.ts`: Effect CLI for `check`, `diff <name>`, and `seed`.
- `src/main.ts`: the runnable demo. One `Database.layer` at the root; `Posts` receives the same `Users` instance the program reads.

## Porting to Postgres

The app services and `Reylo.query` call sites stay the same; the pieces that change are the driver and SQL dialect:

- Replace `@effect/sql-sqlite-node` with `@effect/sql-pg` and point `src/db/Database.ts` at `PgClient.layerConfig`.
- Make the reylo bridge dialect generic (or pin it to `"postgres"`), and let reylo prepare queries against a running Postgres for `typecheck`.
- Rewrite `db/schema.sql` with Postgres types (`bigint generated always as identity`, `timestamptz`, enums/checks) and start the migrations over.
- Replace `sqlite3def` with `psqldef` in `db/cli.ts`; `db:reset` becomes `dbmate drop && dbmate up` then seed.
- Keep `Effect.forEach(..., { concurrency: "unbounded" })` and the resolver: the batch is still one `where id = any(...)`-style statement.
