import { sql } from 'drizzle-orm'
import { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { FastifyBaseLogger, FastifyRequest } from 'fastify'
import { DashboardAccount } from '../plugins/auth'

export const ACTIVITY_EVENTS = ['login', 'login_failed', 'logout', 'page_view'] as const
export type ActivityEvent = (typeof ACTIVITY_EVENTS)[number]

/** An account counts as online if it made an API call this recently. */
export const ONLINE_WINDOW_MINUTES = 15

/**
 * Write one row to dashboard.activity_log. Never throws: tracking must not
 * break logging in or using the dashboard.
 */
export async function recordActivity(
  db: NodePgDatabase,
  log: FastifyBaseLogger,
  request: FastifyRequest,
  email: string,
  event: ActivityEvent,
  path: string | null = null,
) {
  const userAgent = String(request.headers['user-agent'] ?? '').slice(0, 300) || null
  try {
    await db.execute(sql`
      INSERT INTO dashboard.activity_log (email, event, path, ip, user_agent)
      VALUES (${email.slice(0, 200)}, ${event}, ${path ? path.slice(0, 300) : null}, ${request.ip}, ${userAgent})
    `)
  } catch (err) {
    log.error({ err, email, event }, 'could not record dashboard activity')
  }
}

export interface AccountSummary {
  email: string
  role: string
  online: boolean
  last_seen: string | null
  last_login: string | null
  logins: number
  failed_logins: number
  page_views: number
}

/** One row per configured account, with counts over the last `days` days. */
export async function getSummary(
  db: NodePgDatabase,
  accounts: Map<string, DashboardAccount>,
  lastSeenInMemory: Map<string, Date>,
  days: number,
): Promise<AccountSummary[]> {
  const result = await db.execute(sql`
    SELECT email,
           max(at) FILTER (WHERE event <> 'login_failed')             AS last_event,
           max(at) FILTER (WHERE event = 'login')                     AS last_login,
           max(at) FILTER (WHERE event = 'logout')                    AS last_logout,
           count(*) FILTER (WHERE event = 'login'        AND at >= now() - make_interval(days => ${days})) AS logins,
           count(*) FILTER (WHERE event = 'login_failed' AND at >= now() - make_interval(days => ${days})) AS failed_logins,
           count(*) FILTER (WHERE event = 'page_view'    AND at >= now() - make_interval(days => ${days})) AS page_views
    FROM dashboard.activity_log
    WHERE event <> 'login_failed' OR at >= now() - make_interval(days => ${days})
    GROUP BY email
  `)
  const byEmail = new Map(
    (result.rows as Record<string, unknown>[]).map((r) => [String(r.email), r]),
  )

  const onlineSince = Date.now() - ONLINE_WINDOW_MINUTES * 60_000
  return [...accounts.values()].map((a) => {
    const row = byEmail.get(a.email)
    const dbLast = row?.last_event ? new Date(String(row.last_event)) : null
    const memLast = lastSeenInMemory.get(a.email) ?? null
    const lastSeen = [dbLast, memLast].filter((d): d is Date => d !== null)
      .sort((x, y) => y.getTime() - x.getTime())[0] ?? null
    // Logging out ends "online" until the account does something again.
    const lastLogout = row?.last_logout ? new Date(String(row.last_logout)) : null
    const loggedOutSince = lastLogout !== null && lastSeen !== null && lastLogout.getTime() >= lastSeen.getTime() - 1000
    return {
      email: a.email,
      role: a.role,
      online: lastSeen !== null && lastSeen.getTime() >= onlineSince && !loggedOutSince,
      last_seen: lastSeen?.toISOString() ?? null,
      last_login: row?.last_login ? new Date(String(row.last_login)).toISOString() : null,
      logins: Number(row?.logins ?? 0),
      failed_logins: Number(row?.failed_logins ?? 0),
      page_views: Number(row?.page_views ?? 0),
    }
  })
}

export interface ActivityFilters {
  email?: string
  event?: ActivityEvent
  days: number
  limit: number
  offset: number
}

/** Newest-first event list, with the total for paging. */
export async function getLog(db: NodePgDatabase, f: ActivityFilters) {
  const where = sql`
    WHERE at >= now() - make_interval(days => ${f.days})
    ${f.email ? sql`AND email = ${f.email.toLowerCase()}` : sql``}
    ${f.event ? sql`AND event = ${f.event}` : sql``}
  `
  const [rows, total] = await Promise.all([
    db.execute(sql`
      SELECT id, at, email, event, path, ip, user_agent
      FROM dashboard.activity_log
      ${where}
      ORDER BY at DESC, id DESC
      LIMIT ${f.limit} OFFSET ${f.offset}
    `),
    db.execute(sql`SELECT count(*)::int AS n FROM dashboard.activity_log ${where}`),
  ])
  return {
    total: Number((total.rows[0] as { n: number }).n),
    rows: (rows.rows as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      at: new Date(String(r.at)).toISOString(),
      email: String(r.email),
      event: String(r.event),
      path: (r.path as string | null) ?? null,
      ip: (r.ip as string | null) ?? null,
      user_agent: (r.user_agent as string | null) ?? null,
    })),
  }
}
