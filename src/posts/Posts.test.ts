import { describe, expect, it } from "@effect/vitest"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as SqlClient from "effect/sql/SqlClient"
import * as QueryDiagnostics from "../testing/QueryDiagnostics.ts"
import * as TestDatabase from "../testing/TestDatabase.ts"
import * as Users from "../users/Users.ts"
import * as Posts from "./Posts.ts"

const TestLayer = Layer.mergeAll(
  TestDatabase.layer,
  QueryDiagnostics.layer,
  Posts.layer.pipe(Layer.provideMerge(Users.layer)),
)

describe("Posts", () => {
  it.layer(TestLayer, { buildPerTest: true })((it) => {
    const seed = Effect.gen(function* () {
      const users = yield* Users.Service
      const posts = yield* Posts.Service
      const ada = yield* users.create("ada", "ada@example.com")
      const grace = yield* users.create("grace", "grace@example.com")
      yield* posts.create(ada.id, "Effect + Reylo")
      yield* posts.create(ada.id, "SQL-first")
      yield* posts.create(grace.id, "Batching with SqlResolver")
      return { ada, grace }
    })

    it.effect(
      "lists posts, then resolves distinct authors in one keep-batch",
      () =>
        Effect.gen(function* () {
          const queries = yield* QueryDiagnostics.Service
          const { ada, grace } = yield* seed

          const service = yield* Posts.Service
          const posts = yield* service.list()

          expect(posts.map((post) => post.title)).toEqual([
            "Effect + Reylo",
            "SQL-first",
            "Batching with SqlResolver",
          ])
          expect(posts.map((post) => post.author.name)).toEqual([
            "ada",
            "ada",
            "grace",
          ])
          expect(posts.every((post) => post.author.bio === null)).toBe(true)

          expect(queries.find("src/posts/queries/list_posts.sql").length).toBe(
            1,
          )
          const authors = queries.find(
            "src/users/queries/find_users_by_ids.sql",
          )
          expect(authors.length).toBe(1)
          expect(authors[0]?.params.ids).toEqual([ada.id, grace.id])
        }),
    )

    it.effect(
      "fails with MissingAuthor for a post whose user does not exist",
      () =>
        Effect.gen(function* () {
          const missing = Users.UserId.make(999_999)
          const sql = yield* SqlClient.SqlClient
          const posts = yield* Posts.Service
          // Defer the foreign key to the commit, then read the orphan and roll back.
          // The app's connection keeps SQLite's default enforcement on.
          const error = yield* Effect.flip(
            sql.withTransaction(
              Effect.gen(function* () {
                yield* sql.unsafe("pragma defer_foreign_keys = on")
                yield* posts.create(missing, "Orphan")
                return yield* posts.list()
              }),
            ),
          )

          expect(error).toMatchObject({
            _tag: "Posts.MissingAuthor",
            userId: missing,
          })
        }),
    )
  })
})
