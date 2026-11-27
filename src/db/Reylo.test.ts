import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as SqlClient from "effect/sql/SqlClient"
import * as Reylo from "../db/Reylo.ts"
import findUserQuery from "../testing/queries/find_user.sql"
import noopQuery from "../testing/queries/noop.sql"
import * as TestDatabase from "../testing/TestDatabase.ts"
import insertUserQuery from "../users/queries/insert_user.sql"
import listUsersQuery from "../users/queries/list_users.sql"
import * as Users from "../users/Users.ts"

const InsertUserInput = Schema.Struct({
  name: Schema.NonEmptyString,
  email: Schema.NullOr(Schema.String),
})

const noop = Reylo.query({
  query: noopQuery,
  request: Schema.Struct({ id: Schema.Natural }),
  result: Schema.Void,
})

const findUser = Reylo.query({
  query: findUserQuery,
  request: Schema.Struct({ id: Schema.Int }),
  result: Schema.NullOr(Users.User),
})

const listUsers = Reylo.query({
  query: listUsersQuery,
  request: Schema.Void,
  result: Schema.Array(Users.User),
})

const insertUser = Reylo.query({
  query: insertUserQuery,
  request: InsertUserInput,
  result: Users.User,
})

const TestLayer = Layer.mergeAll(TestDatabase.layer, Users.layer)

describe("Reylo.query", () => {
  it.layer(TestLayer, { buildPerTest: true })((it) => {
    it.effect(
      "preserves the statement's object, null, array and void cardinality",
      () =>
        Effect.gen(function* () {
          const ada = yield* insertUser({
            name: "ada",
            email: "ada@example.com",
          })
          const one = yield* findUser({ id: ada.id })
          const none = yield* findUser({ id: 999_999 })
          const many = yield* listUsers()
          const voided = yield* noop({ id: ada.id })

          expect(ada).toEqual({
            id: ada.id,
            name: "ada",
            email: "ada@example.com",
            bio: null,
          })
          expect(one).toEqual(ada)
          expect(none).toBe(null)
          expect(Array.isArray(many)).toBe(true)
          expect(many).toEqual([ada])
          expect(voided).toBe(undefined)
        }),
    )

    it.effect("surfaces request and result schema failures", () =>
      Effect.gen(function* () {
        const requestError = yield* Effect.flip(noop({ id: -1 }))
        expect(requestError._tag).toBe("SchemaError")

        const sql = yield* SqlClient.SqlClient
        yield* sql.unsafe(
          "insert into users (id, name, email, bio) values (424242, '', null, null)",
        )
        const resultError = yield* Effect.flip(findUser({ id: 424242 }))
        expect(resultError._tag).toBe("SchemaError")
      }),
    )

    it.effect("does not swallow SQL failures", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const error = yield* Effect.flip(
          sql.withTransaction(
            Effect.gen(function* () {
              yield* sql.unsafe("drop table users")
              return yield* listUsers()
            }),
          ),
        )
        expect(error._tag).toBe("SqlError")
      }),
    )

    it.effect("keeps its schema after a rolled-back failure", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const users = yield* Users.Service
        const exit = yield* Effect.exit(
          sql.withTransaction(
            Effect.gen(function* () {
              yield* sql.unsafe("drop table users")
              return yield* Effect.fail("rollback" as const)
            }),
          ),
        )
        expect(exit._tag).toBe("Failure")

        const ada = yield* users.create("ada", null)
        const list = yield* users.list()
        expect(list).toEqual([ada])
      }),
    )
  })
})
