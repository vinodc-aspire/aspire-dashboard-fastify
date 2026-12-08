import fp from 'fastify-plugin'
import jwt from '@fastify/jwt'
import { FastifyReply, FastifyRequest } from 'fastify'
import { DashboardRole, DashboardUser, findUserById, ROLES } from '../services/dashboardUsers.service'

/**
 * Dashboard login.
 *
 * Accounts live in the dashboard.users table and are managed from the
 * owner-only "Dashboard Users" page.
 * role "owner"  = full access + Login Activity + Dashboard Users
 * role "admin"  = full access
 * role "viewer" = read-only (GET only), no Test Accounts endpoints
 *
 * Every /api/* route requires a valid Bearer token except POST /api/auth/login.
 * Each request re-reads the user, so a disabled account, a role change or a
 * password reset (token_version bump) takes effect on the very next request.
 */

export { ROLES }
export type { DashboardRole }

export interface DashboardTokenPayload {
  sub: number
  email: string
  role: DashboardRole
  /** users.token_version when the token was issued */
  tv: number
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: DashboardTokenPayload
    user: DashboardTokenPayload
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Last authenticated API request per account (in memory; resets on restart). */
    dashboardLastSeen: Map<string, Date>
    signDashboardToken: (user: DashboardUser) => string
  }
  interface FastifyRequest {
    /** The signed-in account, as currently stored (set for authenticated /api routes). */
    dashboardUser: DashboardUser
  }
}

export const TOKEN_TTL = '12h'

const PUBLIC_ROUTES = new Set(['POST /api/auth/login'])

/** Calls every signed-in account may make, whatever its role. */
const SELF_SERVICE_ROUTES = new Set(['POST /api/auth/logout', 'POST /api/activity/page-view'])

/** Route prefixes only the owner may use. */
const OWNER_ONLY_PREFIXES = ['/api/activity', '/api/dashboard-users']

function isAllowed(role: DashboardRole, method: string, route: string): boolean {
  if (SELF_SERVICE_ROUTES.has(`${method} ${route}`)) return true
  if (OWNER_ONLY_PREFIXES.some((p) => route === p || route.startsWith(`${p}/`))) return role === 'owner'
  if (role === 'viewer') {
    if (method !== 'GET' && method !== 'HEAD') return false
    return !route.startsWith('/api/test-accounts')
  }
  return true
}

export default fp(async (app) => {
  const secret = process.env.JWT_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters')
  }

  app.decorate('dashboardLastSeen', new Map<string, Date>())
  app.decorateRequest('dashboardUser', null as unknown as DashboardUser)

  await app.register(jwt, { secret, sign: { expiresIn: TOKEN_TTL } })

  app.decorate('signDashboardToken', (user: DashboardUser) =>
    app.jwt.sign({ sub: user.id, email: user.email, role: user.role, tv: user.token_version }),
  )

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.method === 'OPTIONS') return
    // Decide on the matched route pattern, not the raw URL, so encoded or odd
    // spellings of a path can't dodge the checks. Unmatched URLs fall through to 404.
    const route = request.routeOptions.url
    if (!route || !route.startsWith('/api/')) return
    if (PUBLIC_ROUTES.has(`${request.method} ${route}`)) return

    try {
      await request.jwtVerify()
    } catch {
      return reply.status(401).send({ error: 'Unauthorized' })
    }

    // Tokens from before the users table (no sub/tv) are no longer accepted.
    const { sub, tv } = request.user
    if (!Number.isInteger(sub) || !Number.isInteger(tv)) {
      return reply.status(401).send({ error: 'Unauthorized' })
    }

    const user = await findUserById(app.db, sub)
    if (!user || !user.is_active || user.token_version !== tv) {
      return reply.status(401).send({ error: 'Unauthorized' })
    }

    // The role always comes from the table, never from the token.
    if (!isAllowed(user.role, request.method, route)) {
      return reply.status(403).send({ error: 'Forbidden' })
    }

    request.dashboardUser = user
    app.dashboardLastSeen.set(user.email, new Date())
  })
})
