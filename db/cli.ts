import * as NodePath from "node:path"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Argument from "effect/cli/Argument"
import * as CliError from "effect/cli/CliError"
import * as Command from "effect/cli/Command"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import * as SqlClient from "effect/sql/SqlClient"
import * as Stream from "effect/Stream"
import * as Database from "#src/db/Database"
import * as Posts from "#src/posts/Posts"
import * as Users from "#src/users/Users"

const root = NodePath.resolve(import.meta.dirname, "..")
const schemaFile = NodePath.join(root, "db", "schema.sql")
const migrationsDir = NodePath.join(root, "db", "migrations")

interface CommandOutput {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

const runCommand = (
  command: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly env?: Record<string, string | undefined>
  },
): Effect.Effect<
  CommandOutput,
  CliError.UserError,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = ChildProcess.make(command, args, {
      cwd: root,
      env: options?.env,
      extendEnv: true,
    })
    const result = yield* Effect.scoped(
      Effect.flatMap(spawner.spawn(child), (handle) =>
        Effect.all(
          {
            stdout: Stream.mkString(Stream.decodeText(handle.stdout)),
            stderr: Stream.mkString(Stream.decodeText(handle.stderr)),
            exitCode: handle.exitCode,
          },
          { concurrency: "unbounded" },
        ),
      ),
    )
    return { ...result, exitCode: Number(result.exitCode) }
  }).pipe(
    Effect.mapError(
      (cause) =>
        new CliError.UserError({
          cause,
          userMessage: `failed to run ${command}: ${cause.message}${
            command === "sqlite3def"
              ? "\nsqlite3def must be on PATH: https://github.com/sqldef/sqldef/releases"
              : ""
          }`,
        }),
    ),
  )

const run = (
  command: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly env?: Record<string, string | undefined>
  },
) =>
  Effect.flatMap(runCommand(command, args, options), (result) =>
    result.exitCode === 0
      ? Effect.succeed(result.stdout)
      : Effect.fail(
          new CliError.UserError({
            cause: new Error(result.stderr || result.stdout),
            userMessage: `${command} exited with code ${result.exitCode}${
              result.stderr.trim() ? `:\n${result.stderr.trim()}` : ""
            }`,
          }),
        ),
  )

// sqlite3def's dry-run output includes comments and dbmate's transaction wrapper.
const statements = (sql: string) =>
  sql
    .split(/\r?\n/)
    .filter(
      (line) =>
        !line.startsWith("--") && line !== "BEGIN;" && line !== "COMMIT;",
    )
    .join("\n")
    .trim()

const timestamp = () =>
  new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)

const prepareScratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "reylo-db-" })
  const db = NodePath.join(dir, "migrated.db")
  const config = NodePath.join(dir, "sqldef.yml")

  // dbmate's bookkeeping table is not part of the schema
  yield* fs.writeFileString(config, "skip_tables: |\n  schema_migrations\n")

  // scratch db at the current migration state
  yield* run("dbmate", ["--no-dump-schema", "up"], {
    env: {
      DATABASE_URL: `sqlite:${db}`,
      DBMATE_MIGRATIONS_DIR: migrationsDir,
    },
  })

  const sqlite3def = (...args: ReadonlyArray<string>) =>
    run("sqlite3def", [db, "--config", config, "--enable-drop", ...args])

  const dryRun = yield* sqlite3def("--dry-run", "--file", schemaFile)
  const up = statements(dryRun)

  return { fs, dir, db, sqlite3def, up }
})

const check = Effect.scoped(
  Effect.gen(function* () {
    const { up } = yield* prepareScratch
    if (up.length > 0) {
      return yield* new CliError.UserError({
        cause: new Error(up),
        userMessage: `schema.sql is ahead of migrations:\n${up}`,
      })
    }
    yield* Console.log("ok")
  }),
)

const diff = (name: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { fs, dir, sqlite3def, up } = yield* prepareScratch
      if (up.length === 0) {
        yield* Console.log("schema.sql matches migrations, nothing to do")
        return
      }

      // down: from the new schema back to the old one
      const oldSchema = NodePath.join(dir, "old.sql")
      const previous = yield* sqlite3def("--export")
      yield* fs.writeFileString(oldSchema, previous)
      yield* sqlite3def("--file", schemaFile)
      const downDryRun = yield* sqlite3def("--dry-run", "--file", oldSchema)
      const down = statements(downDryRun)

      const file = NodePath.join(migrationsDir, `${timestamp()}_${name}.sql`)
      yield* fs.writeFileString(
        file,
        `-- migrate:up\n${up}\n\n-- migrate:down\n${down}\n`,
      )
      yield* Console.log(`wrote ${file}`)
    }),
  )

const SeedLive = Posts.layer.pipe(
  Layer.provideMerge(Users.layer),
  Layer.provideMerge(Database.layer),
)

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  const users = yield* Users.Service
  const posts = yield* Posts.Service
  const counts = yield* sql.withTransaction(
    Effect.gen(function* () {
      const ada = yield* users.create("ada", "ada@example.com")
      const grace = yield* users.create("grace", "grace@example.com")
      const linus = yield* users.create("linus", null)
      const first = yield* posts.create(ada.id, "Effect + Reylo")
      const second = yield* posts.create(ada.id, "SQL-first")
      const third = yield* posts.create(grace.id, "Batching with SqlResolver")
      return {
        users: [ada, grace, linus].length,
        posts: [first, second, third].length,
      }
    }),
  )
  yield* Effect.log(`seeded ${counts.users} users and ${counts.posts} posts`)
}).pipe(Effect.withSpan("seed"), Effect.provide(SeedLive))

const command = Command.make("db").pipe(
  Command.withDescription("Database migrations, schema diffing, and seeding"),
  Command.withSubcommands([
    Command.make("check", {}, () => check).pipe(
      Command.withDescription(
        "fail if db/schema.sql is ahead of the migrations",
      ),
    ),
    Command.make("diff", { name: Argument.String("name") }, ({ name }) =>
      diff(name),
    ).pipe(
      Command.withDescription(
        "write a dbmate migration from the db/schema.sql diff",
      ),
    ),
    Command.make("seed", {}, () => seed).pipe(
      Command.withDescription("insert the dev fixtures"),
    ),
  ]),
)

NodeRuntime.runMain(
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
  ),
)
