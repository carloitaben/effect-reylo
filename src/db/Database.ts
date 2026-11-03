import { SqliteClient } from "@effect/sql-sqlite-node"
import * as Config from "effect/Config"

// DATABASE_URL is `sqlite:./path` (dbmate + reylo format); node:sqlite wants the bare path
const filename = Config.String("DATABASE_URL").pipe(
  Config.map((url) => url.replace(/^sqlite:/, "")),
)

export const layer = SqliteClient.layerConfig({ filename })
