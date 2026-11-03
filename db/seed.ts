import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import * as Database from "#src/db/Database"
import * as Reylo from "#src/db/Reylo"
import * as Users from "#src/users/Users"

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* Users.create("ada", "ada@example.com")
      yield* Users.create("grace", "grace@example.com")
      yield* Users.create("linus", null)
    }),
  )
  yield* Effect.log(`seeded ${(yield* Users.list()).length} users`)
}).pipe(Effect.withSpan("seed"))

Effect.runPromise(
  seed.pipe(Effect.provide(Layer.merge(Database.layer, Reylo.TracingLive))),
)
