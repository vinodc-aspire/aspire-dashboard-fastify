import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { Type } from '@sinclair/typebox'
import bcrypt from 'bcryptjs'
import { ROLES } from '../plugins/auth'
import { recordActivity } from '../services/activity.service'

const ErrorResponse = Type.Object({ error: Type.String() })

const SessionResponse = Type.Object({
  email: Type.String(),
  role: Type.Union(ROLES.map((r) => Type.Literal(r))),
})

// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10)

export const authRoutes: FastifyPluginAsyncTypebox = async (app) => {
  // POST /api/auth/login — exchange email + password for a 12h token
  app.post('/auth/login', {
    config: {
      rateLimit: {
        max: 10,
        timeWindow: '15 minutes',
        keyGenerator: (req) => {
          const email = String((req.body as { email?: unknown } | undefined)?.email ?? '').toLowerCase()
          return `${req.ip}|${email}`
        },
      },
    },
    schema: {
      body: Type.Object({
        email: Type.String({ maxLength: 200 }),
        password: Type.String({ maxLength: 200 }),
      }),
      response: {
        200: Type.Object({ token: Type.String(), email: Type.String(), role: SessionResponse.properties.role }),
        401: ErrorResponse,
      },
    },
  }, async (request, reply) => {
    const email = request.body.email.trim().toLowerCase()
    const account = app.dashboardAccounts.get(email)
    const ok = await bcrypt.compare(request.body.password, account?.hash ?? DUMMY_HASH)

    if (!account || !ok) {
      request.log.warn({ email, ip: request.ip }, 'dashboard login failed')
      await recordActivity(app.db, request.log, request, email, 'login_failed')
      return reply.status(401).send({ error: 'Invalid email or password' })
    }

    request.log.info({ email, role: account.role, ip: request.ip }, 'dashboard login')
    await recordActivity(app.db, request.log, request, account.email, 'login')
    const token = app.jwt.sign({ email: account.email, role: account.role })
    return reply.send({ token, email: account.email, role: account.role })
  })

  // POST /api/auth/logout — records the logout; the browser then drops its token
  app.post('/auth/logout', {
    schema: { response: { 204: Type.Null() } },
  }, async (request, reply) => {
    await recordActivity(app.db, request.log, request, request.user.email, 'logout')
    return reply.status(204).send(null)
  })

  // GET /api/auth/me — who the current token belongs to
  app.get('/auth/me', {
    schema: { response: { 200: SessionResponse } },
  }, async (request) => {
    return { email: request.user.email, role: request.user.role }
  })
}
