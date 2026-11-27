import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as Reylo from "#src/db/Reylo"
import * as Posts from "#src/posts/Posts"
import * as Users from "#src/users/Users"
import insertPost from "../posts/queries/insert_post.sql"
import insertUser from "../users/queries/insert_user.sql"
import listUsers from "../users/queries/list_users.sql"

const plainNumberId = Effect.gen(function* () {
  const users = yield* Users.Service
  // @ts-expect-error a plain number is not a UserId
  yield* users.get(1)
})
void plainNumberId

// @ts-expect-error the request schema's encoded type is not the SQL parameters
const wrongRequest = Reylo.query({
  query: insertUser,
  request: Schema.Struct({ id: Schema.String }),
  result: Users.User,
})
void wrongRequest

// @ts-expect-error the result schema cannot decode the SQL row
const wrongResult = Reylo.query({
  query: insertUser,
  request: Schema.Struct({
    name: Schema.NonEmptyString,
    email: Schema.NullOr(Schema.String),
  }),
  result: Schema.Struct({ id: Schema.String, name: Schema.String }),
})
void wrongResult

// @ts-expect-error the request is missing the post's userId
const wrongPostRequest = Reylo.query({
  query: insertPost,
  request: Schema.Struct({ title: Schema.NonEmptyString }),
  result: Posts.Post,
})
void wrongPostRequest

// @ts-expect-error a many-row statement returns an array, not one user
const wrongCardinality = Reylo.query({
  query: listUsers,
  request: Schema.Void,
  result: Users.User,
})
void wrongCardinality

const listUsersWithNoParams = Reylo.query({
  query: listUsers,
  request: Schema.Void,
  result: Schema.Array(Users.User),
})

const zeroArgCall = Effect.gen(function* () {
  yield* listUsersWithNoParams()
  // @ts-expect-error a void request takes no input
  yield* listUsersWithNoParams({})
})
void zeroArgCall

// @ts-expect-error a void request cannot bind the insert's parameters
const voidInsert = Reylo.query({
  query: insertUser,
  request: Schema.Void,
  result: Users.User,
})
void voidInsert
