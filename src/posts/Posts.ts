import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Reylo from "#src/db/Reylo"
import * as Users from "#src/users/Users"
import insertPost from "./queries/insert_post.sql"
import listPosts from "./queries/list_posts.sql"

/** A post's database id, branded like a user's. */
export const PostId = Schema.Int.pipe(Schema.brand("PostId"))
export type PostId = typeof PostId.Type

export const Post = Schema.Struct({
  id: PostId,
  userId: Users.UserId,
  title: Schema.NonEmptyString,
})
export type Post = typeof Post.Type

export const PostWithAuthor = Schema.Struct({
  ...Post.fields,
  author: Users.User,
})
export type PostWithAuthor = typeof PostWithAuthor.Type

const CreatePostInput = Schema.Struct({
  userId: Post.fields.userId,
  title: Post.fields.title,
})

const createPost = Reylo.query({
  query: insertPost,
  request: CreatePostInput,
  result: Post,
})

const listAllPosts = Reylo.query({
  query: listPosts,
  request: Schema.Void,
  result: Schema.Array(Post),
})

/** A post whose `user_id` names no user, as when foreign keys are not enforced. */
export class MissingAuthor extends Schema.TaggedError<
  MissingAuthor,
  { readonly brand: unique symbol }
>()("Posts.MissingAuthor", {
  postId: PostId,
  userId: Users.UserId,
}) {}

/**
 * Reads run on the caller's ambient `SqlClient`, as `Users` does, so the
 * resolver batches inside the caller's transaction.
 *
 * @effect-expect-leaking SqlClient
 */
export class Service extends Context.Service<Service>()("@effect-reylo/Posts", {
  make: Effect.gen(function* () {
    const users = yield* Users.Service

    const create = Effect.fn("Posts.create")(function* (
      userId: Users.UserId,
      title: string,
    ) {
      return yield* createPost({ userId, title })
    })

    const list = Effect.fn("Posts.list")(function* () {
      const posts = yield* listAllPosts()
      return yield* Effect.forEach(
        posts,
        Effect.fnUntraced(function* (post) {
          const author = yield* users.get(post.userId)

          if (Option.isNone(author)) {
            return yield* new MissingAuthor({
              postId: post.id,
              userId: post.userId,
            })
          }

          return PostWithAuthor.make({
            ...post,
            author: author.value,
          })
        }),
        { concurrency: "unbounded" },
      )
    })

    return { create, list }
  }),
}) {}

export const layer = Layer.effect(Service, Service.make)
