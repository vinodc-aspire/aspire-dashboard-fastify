import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { Type } from '@sinclair/typebox'
import { ROLES } from '../plugins/auth'
import { recordActivity } from '../services/activity.service'
import {
  createUser,
  findUserById,
  listUsers,
  PASSWORD_MAX_LENGTH,
  setPassword,
  updateUser,
  UserRuleError,
} from '../services/dashboardUsers.service'

// All routes here are owner-only: the auth hook refuses /api/dashboard-users for other roles.

const ErrorResponse = Type.Object({ error: Type.String() })
const Role = Type.Union(ROLES.map((r) => Type.Literal(r)))
const Nullable = <T extends ReturnType<typeof Type.String>>(t: T) => Type.Union([t, Type.Null()])
const UserItem = Type.Object({
  id: Type.Integer(),
  email: Type.String(),
  name: Type.String(),
  role: Role,
  is_active: Type.Boolean(),
  password_changed_at: Type.String(),
  created_at: Type.String(),
  created_by: Nullable(Type.String()),
  updated_at: Type.String(),
  updated_by: Nullable(Type.String()),
  last_login: Nullable(Type.String()),
})
const Errors = { 400: ErrorResponse, 404: ErrorResponse, 409: ErrorResponse }
const Params = Type.Object({ id: Type.Integer({ minimum: 1 }) })
const Password = Type.String({ maxLength: PASSWORD_MAX_LENGTH })

export const dashboardUsersRoutes: FastifyPluginAsyncTypebox = async (app) => {
  // Turn rule errors (duplicate email, last owner, short password...) into 4xx answers.
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof UserRuleError) return reply.status(err.statusCode).send({ error: err.message })
    throw err
  })

  const byId = async (id: number) => (await listUsers(app.db)).find((u) => u.id === id)!

  // GET /api/dashboard-users
  app.get('/dashboard-users', {
    schema: { response: { 200: Type.Array(UserItem) } },
  }, async () => listUsers(app.db))

  // POST /api/dashboard-users — create an account
  app.post('/dashboard-users', {
    schema: {
      body: Type.Object({
        email: Type.String({ minLength: 3, maxLength: 200 }),
        name: Type.String({ maxLength: 100 }),
        role: Role,
        password: Password,
      }),
      response: { 201: UserItem, ...Errors },
    },
  }, async (request, reply) => {
    const me = request.dashboardUser
    const user = await createUser(app.db, request.body, me.email)
    await recordActivity(app.db, request.log, request, me.email, 'user_created', null, `${user.email} (${user.role})`)
    return reply.status(201).send(await byId(user.id))
  })

  // PATCH /api/dashboard-users/:id — change name, access or active status
  app.patch('/dashboard-users/:id', {
    schema: {
      params: Params,
      body: Type.Object({
        name: Type.Optional(Type.String({ maxLength: 100 })),
        role: Type.Optional(Role),
        is_active: Type.Optional(Type.Boolean()),
      }),
      response: { 200: UserItem, ...Errors },
    },
  }, async (request) => {
    const me = request.dashboardUser
    const { user, what, activeChange } = await updateUser(app.db, request.params.id, request.body, me)
    if (what.length) {
      await recordActivity(app.db, request.log, request, me.email, 'user_updated', null, `${user.email}: ${what.join(', ')}`)
    }
    if (activeChange !== null) {
      await recordActivity(app.db, request.log, request, me.email, activeChange ? 'user_enabled' : 'user_disabled', null, user.email)
    }
    return byId(user.id)
  })

  // POST /api/dashboard-users/:id/reset-password — set a new password, sign them out everywhere
  app.post('/dashboard-users/:id/reset-password', {
    schema: {
      params: Params,
      body: Type.Object({ password: Password }),
      response: { 200: UserItem, ...Errors },
    },
  }, async (request) => {
    const me = request.dashboardUser
    const target = await findUserById(app.db, request.params.id)
    if (!target) throw new UserRuleError(404, 'User not found')
    await setPassword(app.db, target.id, request.body.password, me.email)
    await recordActivity(app.db, request.log, request, me.email, 'password_reset', null, target.email)
    return byId(target.id)
  })
}
