import { sql } from 'drizzle-orm'

/**
 * The Postgres schema that holds the dashboard's own tables (users, activity_log).
 * "dashboard" in production; tests point DASHBOARD_SCHEMA at a throwaway schema.
 */
const name = process.env.DASHBOARD_SCHEMA || 'dashboard'
if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
  throw new Error(`DASHBOARD_SCHEMA "${name}" is not a valid schema name`)
}

export const DASHBOARD_SCHEMA = name
export const USERS_TABLE = sql.raw(`${name}.users`)
export const ACTIVITY_TABLE = sql.raw(`${name}.activity_log`)
