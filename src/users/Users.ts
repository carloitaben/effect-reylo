import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SqlResolver from "effect/sql/SqlResolver"
import * as Reylo from "#src/db/Reylo"
import findUsersByIds from "./queries/find_users_by_ids.sql"
import insertUser from "./queries/insert_user.sql"
import listUsers from "./queries/list_users.sql"

/** A user's database id, branded so a plain number cannot stand in for it. */
export const UserId = Schema.Int.pipe(Schema.brand("UserId"))
export type UserId = typeof UserId.Type

/** Every user field the demo reads and writes; `bio` is part of the projection, not an afterthought. */
export const User = Schema.Struct({
  id: UserId,
  name: Schema.NonEmptyString,
  email: Schema.NullOr(Schema.String),
  bio: Schema.NullOr(Schema.String),
})
export type User = typeof User.Type

const CreateUserInput = Schema.Struct({
  name: User.fields.name,
  email: User.fields.email,
})

const createUser = Reylo.query({
  query: insertUser,
  request: CreateUserInput,
  result: User,
})

const listAllUsers = Reylo.query({
  query: listUsers,
  request: Schema.Void,
  result: Schema.Array(User),
})

/**
 * Queries run on the caller's ambient `SqlClient`, so transactions and request
 * contexts are respected rather than captured at layer construction.
 *
 * @effect-expect-leaking SqlClient
 */
export class Service extends Context.Service<Service>()("@effect-reylo/Users", {
  make: Effect.sync(() => {
    // Effect's SqlResolver partitions batches by transaction, not by client, and
    // executes them with the first request's context. Create it once per layer
    // and keep one root SqlClient; a different client needs a fresh Users layer.
    const findById = SqlResolver.findById({
      Id: UserId,
      Result: User,
      ResultId: (user) => user.id,
      execute: (ids) => Reylo.run(findUsersByIds, { ids: [...ids] }),
    })

    const create = Effect.fn("Users.create")(function* (
      name: string,
      email: string | null,
    ) {
      return yield* createUser({ name, email })
    })

    const get = Effect.fn("Users.get")(function* (id: UserId) {
      return yield* SqlResolver.request(id, findById).pipe(
        Effect.asSome,
        Effect.catchTag("NoSuchElementError", () =>
          Effect.succeed(Option.none<User>()),
        ),
      )
    })

    const list = Effect.fn("Users.list")(function* () {
      return yield* listAllUsers()
    })

    return { create, get, list }
  }),
}) {}

export const layer = Layer.effect(Service, Service.make)
