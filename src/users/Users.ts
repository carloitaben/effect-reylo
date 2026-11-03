import * as Effect from "effect/Effect"
import * as Reylo from "#src/db/Reylo"
import getUser from "./queries/get_user.sql"
import insertUser from "./queries/insert_user.sql"
import listUsers from "./queries/list_users.sql"

export const create = Effect.fn("Users.create")(
  (name: string, email: string | null) =>
    Reylo.run(insertUser, { name, email }),
)

export const get = Effect.fn("Users.get")((id: number) =>
  Reylo.run(getUser, { id }),
)

export const list = Effect.fn("Users.list")(() => Reylo.run(listUsers))
