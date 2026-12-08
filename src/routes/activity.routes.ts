import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox'
import { Type } from '@sinclair/typebox'
import { ACTIVITY_EVENTS, getLog, getSummary, recordActivity } from '../services/activity.service'

const EventType = Type.Union(ACTIVITY_EVENTS.map((e) => Type.Literal(e)))
const Nullable = <T extends ReturnType<typeof Type.String>>(t: T) => Type.Union([t, Type.Null()])

// Same page opened again within this window (e.g. a quick re-render) is not logged twice.
const PAGE_VIEW_DEDUPE_MS = 10_000

export const activityRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const lastPageView = new Map<string, { path: string; at: number }>()

  // POST /api/activity/page-view — any signed-in account; the frontend calls it on navigation
  app.post('/activity/page-view', {
    schema: {
      body: Type.Object({ path: Type.String({ minLength: 1, maxLength: 300 }) }),
      response: { 204: Type.Null() },
    },
  }, async (request, reply) => {
    const email = request.dashboardUser.email
    const prev = lastPageView.get(email)
    const now = Date.now()
    if (!prev || prev.path !== request.body.path || now - prev.at > PAGE_VIEW_DEDUPE_MS) {
      lastPageView.set(email, { path: request.body.path, at: now })
      await recordActivity(app.db, request.log, request, email, 'page_view', request.body.path)
    }
    return reply.status(204).send(null)
  })

  // GET /api/activity/summary?days=30 — owner only: one row per account
  app.get('/activity/summary', {
    schema: {
      querystring: Type.Object({ days: Type.Integer({ minimum: 1, maximum: 365, default: 30 }) }),
      response: {
        200: Type.Array(Type.Object({
          email: Type.String(),
          name: Type.String(),
          role: Type.String(),
          active: Type.Boolean(),
          online: Type.Boolean(),
          last_seen: Nullable(Type.String()),
          last_login: Nullable(Type.String()),
          logins: Type.Integer(),
          failed_logins: Type.Integer(),
          page_views: Type.Integer(),
        })),
      },
    },
  }, async (request) => {
    return getSummary(app.db, app.dashboardLastSeen, request.query.days)
  })

  // GET /api/activity/log — owner only: newest-first events, filterable
  app.get('/activity/log', {
    schema: {
      querystring: Type.Object({
        email: Type.Optional(Type.String({ maxLength: 200 })),
        event: Type.Optional(EventType),
        days: Type.Integer({ minimum: 1, maximum: 365, default: 30 }),
        limit: Type.Integer({ minimum: 1, maximum: 200, default: 50 }),
        offset: Type.Integer({ minimum: 0, default: 0 }),
      }),
      response: {
        200: Type.Object({
          total: Type.Integer(),
          rows: Type.Array(Type.Object({
            id: Type.String(),
            at: Type.String(),
            email: Type.String(),
            event: Type.String(),
            path: Nullable(Type.String()),
            detail: Nullable(Type.String()),
            ip: Nullable(Type.String()),
            user_agent: Nullable(Type.String()),
          })),
        }),
      },
    },
  }, async (request) => {
    return getLog(app.db, request.query)
  })
}
