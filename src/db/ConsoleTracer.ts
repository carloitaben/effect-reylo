import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Tracer from "effect/Tracer"

// Prints `name <- parent` when a span ends: enough to see reylo spans nest under app spans
// and effect's own sql spans nest under reylo's.
const make = (native: Tracer.Tracer) =>
  Tracer.make({
    context: native.context,
    span(options) {
      const span = native.span(options)
      const end = span.end.bind(span)
      span.end = (time, exit) => {
        const parent =
          span.parent._tag === "Some" && span.parent.value._tag === "Span"
            ? span.parent.value.name
            : "-"
        console.log(`span ${span.name} <- ${parent} [${exit._tag}]`)
        end(time, exit)
      }
      return span
    },
  })

export const layer = Layer.effect(Tracer.Tracer)(
  Effect.map(Effect.service(Tracer.Tracer), make),
)
