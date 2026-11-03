import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import * as ConsoleTracer from "#src/db/ConsoleTracer"
import * as Database from "#src/db/Database"
import * as Users from "#src/users/Users"

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const ada = yield* sql.withTransaction(Users.create("ada", "ada@example.com"))
  yield* Console.log("created", ada)
  yield* Console.log("get", yield* Users.get(ada.id))
  yield* Console.log("list", yield* Users.list())
}).pipe(Effect.withSpan("main"))

const MainLive = Layer.mergeAll(Database.layer, ConsoleTracer.layer)

Effect.runPromise(program.pipe(Effect.provide(MainLive)))
