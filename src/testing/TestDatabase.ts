import * as NodeFSSync from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { SqliteClient } from "@effect/sql-sqlite-node"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"

const schemaPath = new URL("../../db/schema.sql", import.meta.url)

/**
 * `db/schema.sql` as the statements SQLite actually stored, in declaration
 * order. SQLite parses the file, so tests never re-implement statement
 * splitting, and the ephemeral database is closed once the statements are read.
 */
const statements: ReadonlyArray<string> = (() => {
  const sqlite = new DatabaseSync(":memory:")
  try {
    sqlite.exec(NodeFSSync.readFileSync(schemaPath, "utf8"))
    return sqlite
      .prepare(
        "select sql from sqlite_schema where sql is not null and name not like 'sqlite_%' order by rowid",
      )
      .all()
      .map((row) => {
        const statement = row["sql"]
        if (typeof statement !== "string") {
          throw new Error("db/schema.sql stored schema SQL that is not text")
        }
        return statement
      })
  } finally {
    sqlite.close()
  }
})()

/**
 * A fresh in-memory database with `db/schema.sql` applied, built anew each time
 * this layer is acquired. Pair it with `it.layer(..., { buildPerTest: true })`
 * so every test gets its own database and no reset step is needed.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* Effect.forEach(statements, (statement) => sql.unsafe(statement), {
      discard: true,
    })
  }),
).pipe(Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })))
