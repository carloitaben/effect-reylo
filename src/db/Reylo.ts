// Bridges reylo queries to Effect: `run(query, params)` executes on the ambient SqlClient
// (so transactions work) and reylo's `reylo:query` tracing channel becomes Effect spans.
import * as dc from "node:diagnostics_channel"
import * as Clock from "effect/Clock"
import type * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import * as SqlError from "effect/sql/SqlError"
import type * as Tracer from "effect/Tracer"
import type { Cardinality, Query, QueryTrace } from "reylo"

export class ReyloError extends Data.TaggedError("ReyloError")<{
  readonly cause: unknown
}> {}

type AnyQuery = Query<any, any, Cardinality, "sqlite", any>

/** What a call carries to the tracing subscriber, keyed by the per-call client reylo reports back. */
interface Call {
  readonly services: Context.Context<never>
  span: Tracer.Span | undefined
}
const calls = new WeakMap<object, Call>()

export const run = <Q extends AnyQuery>(
  query: Q,
  ...args: Parameters<Q["run"]> extends [any, ...infer Rest] ? Rest : never
): Effect.Effect<
  Awaited<ReturnType<Q["run"]>>,
  SqlError.SqlError | ReyloError,
  SqlClient.SqlClient
> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const services = yield* Effect.context<never>()
    const call: Call = { services, span: undefined }
    // reylo's Bun.sql-shaped client: unsafe(text, values) -> Promise<rows>
    const client = {
      unsafe: (text: string, params: unknown[]) => {
        const statement = sql.unsafe(text, params)
        return Effect.runPromiseWith(services)(
          call.span ? Effect.withParentSpan(statement, call.span) : statement,
        )
      },
    }
    calls.set(client, call)
    return yield* Effect.tryPromise({
      try: () =>
        (query.run as (...a: unknown[]) => Promise<any>)(client, ...args),
      catch: (error) =>
        error instanceof SqlError.SqlError
          ? error
          : new ReyloError({ cause: error }),
    })
  })

/** Subscribes to `reylo:query` for the life of the layer; each query call becomes a span. */
export const TracingLive = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.sync(() => {
      const channel = dc.tracingChannel("reylo:query")
      const handlers = {
        start(message: unknown) {
          const trace = message as QueryTrace
          const call = calls.get(trace.client as object)
          if (!call) return
          call.span = Effect.runSyncWith(call.services)(
            Effect.makeSpan(`reylo ${trace.query.source ?? "query"}`, {
              kind: "client",
              attributes: {
                "db.system.name": trace.query.dialect,
                "db.query.text": trace.query.sql,
                "code.file.path": trace.query.source,
              },
            }),
          )
        },
        end() {},
        asyncStart() {},
        asyncEnd(message: unknown) {
          const trace = message as QueryTrace
          const call = calls.get(trace.client as object)
          if (!call?.span) return
          const now = Effect.runSyncWith(call.services)(Clock.currentTimeNanos)
          call.span.end(
            now,
            "error" in trace && trace.error !== undefined
              ? Exit.fail(trace.error)
              : Exit.succeed(trace.result),
          )
        },
        error() {},
      }
      channel.subscribe(handlers)
      return { channel, handlers }
    }),
    ({ channel, handlers }) =>
      Effect.sync(() => void channel.unsubscribe(handlers)),
  ),
)
