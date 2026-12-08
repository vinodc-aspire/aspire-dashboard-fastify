import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { Type } from '@sinclair/typebox'
import bcrypt from 'bcryptjs'
import { ROLES } from '../plugins/auth'
import { recordActivity } from '../services/activity.service'
import {
  findUserByEmail,
  normalizeEmail,
  PASSWORD_MAX_LENGTH,
  setPassword,
  UserRuleError,
} from '../services/dashboardUsers.service'

const ErrorResponse = Type.Object({ error: Type.String() })
const Role = Type.Union(ROLES.map((r) => Type.Literal(r)))
const LoginResponse = Type.Object({ token: Type.String(), email: Type.String(), name: Type.String(), role: Role })

// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12)

// 10 tries per 15 minutes per IP + email. preHandler hook, so the body is parsed.
const passwordRateLimit = (field: 'email' | 'user') => ({
  max: 10,
  timeWindow: '15 minutes',
  keyGenerator: (req: { ip: string; body?: unknown; dashboardUser?: { email: string } }) => {
    const who = field === 'email'
      ? String((req.body as { email?: unknown } | undefined)?.email ?? '').toLowerCase()
      : req.dashboardUser?.email ?? ''
    return `${req.ip}|${who}`
  },
})

export const authRoutes: FastifyPluginAsyncTypebox = async (app) => {
  // POST /api/auth/login — exchange email + password for a 12h token
  app.post('/auth/login', {
    config: { rateLimit: passwordRateLimit('email') },
    schema: {
      body: Type.Object({
        email: Type.String({ maxLength: 200 }),
        password: Type.String({ maxLength: PASSWORD_MAX_LENGTH }),
      }),
      response: { 200: LoginResponse, 401: ErrorResponse },
    },
  }, async (request, reply) => {
    const email = normalizeEmail(request.body.email)
    const user = await findUserByEmail(app.db, email)
    const ok = await bcrypt.compare(request.body.password, user?.password_hash ?? DUMMY_HASH)

    if (!user || !ok || !user.is_active) {
      const why = !user ? 'unknown email' : !ok ? 'wrong password' : 'account disabled'
      request.log.warn({ email, ip: request.ip, why }, 'dashboard login failed')
      await recordActivity(app.db, request.log, request, email, 'login_failed', null, why)
      return reply.status(401).send({ error: 'Invalid email or password' })
    }

    request.log.info({ email, role: user.role, ip: request.ip }, 'dashboard login')
    await recordActivity(app.db, request.log, request, user.email, 'login')
    return reply.send({ token: app.signDashboardToken(user), email: user.email, name: user.name, role: user.role })
  })

  // POST /api/auth/logout — records the logout; the browser then drops its token
  app.post('/auth/logout', {
    schema: { response: { 204: Type.Null() } },
  }, async (request, reply) => {
    await recordActivity(app.db, request.log, request, request.dashboardUser.email, 'logout')
    return reply.status(204).send(null)
  })

  // POST /api/auth/change-password — owner/admin change their own password
  // (viewer is read-only, so the auth hook refuses it). Other sessions of the
  // same account are signed out; this one gets a fresh token.
  app.post('/auth/change-password', {
    config: { rateLimit: passwordRateLimit('user') },
    schema: {
      body: Type.Object({
        current_password: Type.String({ maxLength: PASSWORD_MAX_LENGTH }),
        new_password: Type.String({ maxLength: PASSWORD_MAX_LENGTH }),
      }),
      response: { 200: LoginResponse, 400: ErrorResponse, 401: ErrorResponse },
    },
  }, async (request, reply) => {
    const me = request.dashboardUser
    if (!(await bcrypt.compare(request.body.current_password, me.password_hash))) {
      return reply.status(400).send({ error: 'Your current password is not correct' })
    }
    if (request.body.new_password === request.body.current_password) {
      return reply.status(400).send({ error: 'The new password must be different' })
    }
    try {
      const updated = await setPassword(app.db, me.id, request.body.new_password, me.email)
      await recordActivity(app.db, request.log, request, me.email, 'password_changed', null, 'changed own password')
      return reply.send({ token: app.signDashboardToken(updated), email: updated.email, name: updated.name, role: updated.role })
    } catch (err) {
      if (err instanceof UserRuleError) return reply.status(400).send({ error: err.message })
      throw err
    }
  })

  // GET /api/auth/me — who the current token belongs to
  app.get('/auth/me', {
    schema: { response: { 200: Type.Object({ email: Type.String(), name: Type.String(), role: Role }) } },
  }, async (request) => {
    const u = request.dashboardUser
    return { email: u.email, name: u.name, role: u.role }
  })
}
