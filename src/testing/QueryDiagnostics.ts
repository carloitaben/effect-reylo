import * as NodeDiagnosticsChannel from "node:diagnostics_channel"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type { QueryTrace } from "reylo"

export type Shape = {
  readonly events: () => ReadonlyArray<QueryTrace>
  readonly find: (source: string) => ReadonlyArray<QueryTrace>
}

/** The queries reylo ran during the test, captured from its tracing channel. */
export class Service extends Context.Service<Service, Shape>()(
  "@effect-reylo/testing/QueryDiagnostics",
) {}

export const layer = Layer.effect(
  Service,
  Effect.acquireRelease(
    Effect.sync(() => {
      const events: Array<QueryTrace> = []
      const channel =
        NodeDiagnosticsChannel.tracingChannel<QueryTrace>("reylo:query")
      const start = (message: QueryTrace) => {
        events.push(message)
      }
      channel.subscribe({ start })
      return {
        events,
        stop: () => channel.unsubscribe({ start }),
      }
    }),
    (capture) => Effect.sync(capture.stop),
  ).pipe(
    Effect.map((capture) =>
      Service.of({
        events: () => capture.events,
        find: (source) =>
          capture.events.filter((event) => event.query.source === source),
      }),
    ),
  ),
)
