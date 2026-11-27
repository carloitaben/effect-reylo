import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as ConsoleTracer from "#src/db/ConsoleTracer"
import * as Database from "#src/db/Database"
import * as Posts from "#src/posts/Posts"
import * as Users from "#src/users/Users"

const program = Effect.gen(function* () {
  const users = yield* Users.Service
  const posts = yield* Posts.Service

  const allUsers = yield* users.list()
  yield* Console.log("users", allUsers)

  const allPosts = yield* posts.list()
  yield* Console.log("posts", allPosts)

  const first = allUsers[0]
  if (first !== undefined) {
    const fetched = yield* users.get(first.id)
    yield* Console.log("get", fetched)
  }
}).pipe(Effect.withSpan("main"))

const PostsLive = Posts.layer.pipe(Layer.provideMerge(Users.layer))
const MainLive = Layer.mergeAll(Database.layer, ConsoleTracer.layer, PostsLive)

void Effect.runPromise(program.pipe(Effect.provide(MainLive)))
