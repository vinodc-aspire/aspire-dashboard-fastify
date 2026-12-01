import fp from 'fastify-plugin'
import jwt from '@fastify/jwt'
import { FastifyReply, FastifyRequest } from 'fastify'

/**
 * Dashboard login accounts.
 *
 * Accounts live in the DASHBOARD_USERS env var as a JSON array:
 *   [{"email":"tech@aspirelearning.app","hash":"<bcrypt>","role":"owner"}, ...]
 * role "owner"  = full access + Login Activity tracker
 * role "admin"  = full access
 * role "viewer" = read-only (GET only), no Test Accounts endpoints
 *
 * Every /api/* route requires a valid Bearer token except POST /api/auth/login.
 */

export const ROLES = ['owner', 'admin', 'viewer'] as const
export type DashboardRole = (typeof ROLES)[number]

export interface DashboardAccount {
  email: string
  hash: string
  role: DashboardRole
}

export interface DashboardTokenPayload {
  email: string
  role: DashboardRole
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: DashboardTokenPayload
    user: DashboardTokenPayload
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    dashboardAccounts: Map<string, DashboardAccount>
    /** Last authenticated API request per account (in memory; resets on restart). */
    dashboardLastSeen: Map<string, Date>
  }
}

export const TOKEN_TTL = '12h'

const PUBLIC_ROUTES = new Set(['POST /api/auth/login'])

/** Calls every signed-in account may make, whatever its role. */
const SELF_SERVICE_ROUTES = new Set(['POST /api/auth/logout', 'POST /api/activity/page-view'])

export function loadAccounts(raw: string | undefined): Map<string, DashboardAccount> {
  if (!raw) throw new Error('DASHBOARD_USERS is not set')
  const parsed = JSON.parse(raw) as DashboardAccount[]
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('DASHBOARD_USERS must be a non-empty JSON array')
  }
  const accounts = new Map<string, DashboardAccount>()
  for (const a of parsed) {
    if (!a.email || !a.hash?.startsWith('$2') || !ROLES.includes(a.role)) {
      throw new Error(`DASHBOARD_USERS has an invalid entry for ${a.email ?? '(no email)'}`)
    }
    accounts.set(a.email.trim().toLowerCase(), { ...a, email: a.email.trim().toLowerCase() })
  }
  return accounts
}

function isAllowed(role: DashboardRole, method: string, route: string): boolean {
  if (SELF_SERVICE_ROUTES.has(`${method} ${route}`)) return true
  if (route.startsWith('/api/activity')) return role === 'owner'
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

  app.decorate('dashboardAccounts', loadAccounts(process.env.DASHBOARD_USERS))
  app.decorate('dashboardLastSeen', new Map<string, Date>())
  app.log.info(`Dashboard auth: ${app.dashboardAccounts.size} accounts loaded`)

  await app.register(jwt, { secret, sign: { expiresIn: TOKEN_TTL } })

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

    // A token for an account that has since been removed stops working,
    // and the role always comes from the current account list, not the token.
    const account = app.dashboardAccounts.get(request.user.email)
    if (!account) return reply.status(401).send({ error: 'Unauthorized' })

    if (!isAllowed(account.role, request.method, route)) {
      return reply.status(403).send({ error: 'Forbidden' })
    }

    app.dashboardLastSeen.set(account.email, new Date())
  })
})
