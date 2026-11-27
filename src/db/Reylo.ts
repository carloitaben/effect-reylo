import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import type { Cardinality, ParamsArg, Query } from "reylo"

export class ReyloError extends Data.TaggedError("ReyloError")<{
  readonly cause: unknown
}> {}

type AnyQuery = Query<any, any, Cardinality, "sqlite", any>

/**
 * Runs a reylo query on the ambient `SqlClient`, keeping reylo's tracing channel
 * nested under the caller's span.
 */
export const run = <Q extends AnyQuery>(
  query: Q,
  ...args: ParamsArg<Q["~reylo"]["input"]>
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

/**
 * A typed query: the request schema encodes the call's input into the SQL
 * parameters, and the result schema decodes the full value reylo materialized
 * (a row, an array of rows, null, or void).
 *
 * The SQL types are not widened: encoding must produce the exact parameters the
 * statement takes, and the materialized result must be decodable as the result
 * schema's encoded type. A `Schema.Void` request takes no input, so the query is
 * called with no arguments.
 */
export type SqlQuery<
  Request extends Schema.Constraint,
  Result extends Schema.Constraint,
> = (
  input: Request["Type"],
) => Effect.Effect<
  Result["Type"],
  Schema.SchemaError | SqlError.SqlError | ReyloError,
  SqlClient.SqlClient | Request["EncodingServices"] | Result["DecodingServices"]
>

type RequestParams<Request extends Schema.Constraint> = [
  Request["Encoded"],
] extends [void]
  ? Record<never, never>
  : Request["Encoded"]

type RequestMatches<Q extends AnyQuery, Request extends Schema.Constraint> = [
  RequestParams<Request>,
] extends [Q["~reylo"]["input"]]
  ? unknown
  : {
      readonly "Request.Encoded must match the query's SQL parameters": never
    }

type ResultMatches<Q extends AnyQuery, Result extends Schema.Constraint> = [
  Awaited<ReturnType<Q["run"]>>,
] extends [Result["Encoded"]]
  ? unknown
  : {
      readonly "Result.Encoded must match the query's materialized result": never
    }

export const query = <
  Q extends AnyQuery,
  Request extends Schema.Constraint,
  Result extends Schema.Constraint,
>(
  definition: {
    readonly query: Q
    readonly request: Request
    readonly result: Result
  } & RequestMatches<Q, Request> &
    ResultMatches<Q, Result>,
): SqlQuery<Request, Result> => {
  const encodeRequest = Schema.encodeEffect(definition.request)
  const decodeResult = Schema.decodeEffect(definition.result)

  return Effect.fnUntraced(function* (input: Request["Type"]) {
    const params = yield* encodeRequest(input)
    // A void request encodes `undefined`: no parameters are bound, and reylo
    // reads that as the empty parameter set its statement takes.
    const result = yield* run(definition.query, params)
    return yield* decodeResult(result)
  })
}
