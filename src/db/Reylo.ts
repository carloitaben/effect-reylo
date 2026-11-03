import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import type { Cardinality, Query } from "reylo"

export class ReyloError extends Data.TaggedError("ReyloError")<{
  readonly cause: unknown
}> {}

type AnyQuery = Query<any, any, Cardinality, "sqlite", any>

export const run = <Q extends AnyQuery>(
  query: Q,
  ...args: Parameters<Q["run"]> extends [any, ...infer Rest] ? Rest : never
): Effect.Effect<
  Awaited<ReturnType<Q["run"]>>,
  SqlError.SqlError | ReyloError,
  SqlClient.SqlClient
> =>
  Effect.useSpan(
    `reylo ${query.source ?? "query"}`,
    {
      kind: "client",
      attributes: {
        "db.system.name": query.dialect,
        "db.query.text": query.sql,
        "code.file.path": query.source,
      },
    },
    (span) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const services = yield* Effect.context<never>()
        // reylo's Bun.sql-shaped client: unsafe(text, values) -> Promise<rows>
        const client = {
          unsafe: (text: string, params: unknown[]) => {
            const statement = sql.unsafe(text, params)
            return Effect.runPromiseWith(services)(
              Effect.withParentSpan(statement, span),
            )
          },
        }
        return yield* Effect.tryPromise({
          try: () =>
            (query.run as (...a: unknown[]) => Promise<any>)(client, ...args),
          catch: (error) =>
            error instanceof SqlError.SqlError
              ? error
              : new ReyloError({ cause: error }),
        })
      }),
  )
