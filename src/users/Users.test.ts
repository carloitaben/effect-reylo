import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as SqlClient from "effect/sql/SqlClient"
import * as QueryDiagnostics from "../testing/QueryDiagnostics.ts"
import * as TestDatabase from "../testing/TestDatabase.ts"
import * as Users from "./Users.ts"

const TestLayer = Layer.mergeAll(
  TestDatabase.layer,
  QueryDiagnostics.layer,
  Users.layer,
)

describe("Users", () => {
  it.layer(TestLayer, { buildPerTest: true })((it) => {
    it.effect("creates, lists and gets full branded users", () =>
      Effect.gen(function* () {
        const users = yield* Users.Service
        const ada = yield* users.create("ada", "ada@example.com")
        const grace = yield* users.create("grace", null)
        const list = yield* users.list()
        const some = yield* users.get(ada.id)
        const none = yield* users.get(Users.UserId.make(999_999))

        expect(ada).toEqual({
          id: ada.id,
          name: "ada",
          email: "ada@example.com",
          bio: null,
        })
        expect(grace.email).toBe(null)
        expect(list.map((user) => user.name)).toEqual(["ada", "grace"])
        expect(Option.isSome(some)).toBe(true)
        expect(Option.getOrThrow(some).id).toBe(ada.id)
        expect(Option.isNone(none)).toBe(true)
      }),
    )

    it.effect("surfaces schema failures instead of inserting bad input", () =>
      Effect.gen(function* () {
        const users = yield* Users.Service
        const error = yield* Effect.flip(users.create("", null))
        expect(error._tag).toBe("SchemaError")

        const afterFailure = yield* users.list()
        expect(afterFailure).toEqual([])
      }),
    )

    it.effect("surfaces a malformed stored user instead of None", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const users = yield* Users.Service
        yield* sql.unsafe(
          "insert into users (id, name, email, bio) values (424242, '', null, null)",
        )
        const error = yield* Effect.flip(users.get(Users.UserId.make(424242)))
        expect(error._tag).toBe("SchemaError")
      }),
    )

    it.effect("starts from an empty database before writing id 424242", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const users = yield* Users.Service

        const empty = yield* users.list()
        expect(empty).toEqual([])

        yield* sql.unsafe(
          "insert into users (id, name, email, bio) values (424242, 'first', null, null)",
        )
        const list = yield* users.list()
        expect(list).toEqual([
          { id: 424242, name: "first", email: null, bio: null },
        ])
      }),
    )

    it.effect(
      "starts from an empty database before writing id 424242 again",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const users = yield* Users.Service

          const empty = yield* users.list()
          expect(empty).toEqual([])

          yield* sql.unsafe(
            "insert into users (id, name, email, bio) values (424242, 'second', null, null)",
          )
          const list = yield* users.list()
          expect(list).toEqual([
            { id: 424242, name: "second", email: null, bio: null },
          ])
        }),
    )

    it.effect("dedupes concurrent gets into one multi-id query", () =>
      Effect.gen(function* () {
        const users = yield* Users.Service
        const queries = yield* QueryDiagnostics.Service
        const ada = yield* users.create("ada", null)
        const grace = yield* users.create("grace", null)
        const found = yield* Effect.all(
          [users.get(ada.id), users.get(ada.id), users.get(grace.id)],
          { concurrency: "unbounded" },
        )

        expect(found.every(Option.isSome)).toBe(true)
        const finds = queries.find("src/users/queries/find_users_by_ids.sql")
        expect(finds.length).toBe(1)
        expect(finds[0]?.params.ids).toEqual([ada.id, grace.id])
        expect(
          queries
            .events()
            .filter((event) =>
              event.query.source?.startsWith("src/users/queries/"),
            ).length,
        ).toBe(3)
      }),
    )

    it.effect("separates resolver batches by transaction", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const users = yield* Users.Service
        const queries = yield* QueryDiagnostics.Service
        const ada = yield* users.create("ada", null)
        const found = yield* Effect.all(
          [
            sql.withTransaction(users.get(ada.id)),
            sql.withTransaction(users.get(ada.id)),
          ],
          { concurrency: "unbounded" },
        )

        expect(found.every(Option.isSome)).toBe(true)
        expect(
          queries.find("src/users/queries/find_users_by_ids.sql").length,
        ).toBe(2)
      }),
    )

    it.effect("keeps independent graphs on their own client and resolver", () =>
      Effect.gen(function* () {
        const graph = Layer.mergeAll(TestDatabase.layer, Users.layer)

        const readAt = (name: string) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            const users = yield* Users.Service
            yield* sql.unsafe(
              "insert into users (id, name, email, bio) values (424242, ?, null, null)",
              [name],
            )
            const found = yield* users.get(Users.UserId.make(424242))
            return { client: sql, user: Option.getOrThrow(found) }
          }).pipe(Effect.provide(graph, { local: true }))

        const [one, two] = yield* Effect.all(
          [readAt("from-one"), readAt("from-two")],
          { concurrency: "unbounded" },
        )

        expect(one.client).not.toBe(two.client)
        expect(one.user.name).toBe("from-one")
        expect(two.user.name).toBe("from-two")
      }),
    )

    it.effect(
      "reads uncommitted rows in a transaction and rolls them back",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const users = yield* Users.Service
          const seen = yield* Ref.make(Option.none<Users.User>())

          const exit = yield* Effect.exit(
            sql.withTransaction(
              Effect.gen(function* () {
                const temp = yield* users.create("temp", null)
                const found = yield* users.get(temp.id)
                yield* Ref.set(seen, found)
                return yield* Effect.fail("rollback" as const)
              }),
            ),
          )

          expect(exit._tag).toBe("Failure")

          const rolledBackSeen = yield* Ref.get(seen)
          expect(Option.isSome(rolledBackSeen)).toBe(true)
          const afterRollback = yield* users.list()
          expect(afterRollback).toEqual([])
        }),
    )

    it.effect("surfaces resolver SQL failures instead of None", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const users = yield* Users.Service
        const ada = yield* users.create("ada", null)
        const error = yield* Effect.flip(
          sql.withTransaction(
            Effect.gen(function* () {
              yield* sql.unsafe("alter table users rename to users_gone")
              return yield* users.get(ada.id)
            }),
          ),
        )

        expect(error._tag).toBe("SqlError")
      }),
    )
  })
})
