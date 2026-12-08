import { sql } from 'drizzle-orm'
import { NodePgDatabase } from 'drizzle-orm/node-postgres'
import bcrypt from 'bcryptjs'
import { ACTIVITY_TABLE, USERS_TABLE } from './dashboardSchema'

export const ROLES = ['owner', 'admin', 'viewer'] as const
export type DashboardRole = (typeof ROLES)[number]

export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 200
const BCRYPT_COST = 12

export interface DashboardUser {
  id: number
  email: string
  name: string
  role: DashboardRole
  password_hash: string
  is_active: boolean
  token_version: number
}

export interface DashboardUserListItem {
  id: number
  email: string
  name: string
  role: DashboardRole
  is_active: boolean
  password_changed_at: string
  created_at: string
  created_by: string | null
  updated_at: string
  updated_by: string | null
  last_login: string | null
}

/** Thrown for problems the caller should see (bad input, rule broken). */
export class UserRuleError extends Error {
  constructor(public statusCode: 400 | 404 | 409, message: string) {
    super(message)
  }
}

const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null)

function toUser(r: Record<string, unknown>): DashboardUser {
  return {
    id: Number(r.id),
    email: String(r.email),
    name: String(r.name ?? ''),
    role: r.role as DashboardRole,
    password_hash: String(r.password_hash),
    is_active: Boolean(r.is_active),
    token_version: Number(r.token_version),
  }
}

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase()
}

export function checkPassword(password: string) {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new UserRuleError(400, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new UserRuleError(400, 'Password is too long')
  }
}

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_COST)

export async function findUserByEmail(db: NodePgDatabase, email: string) {
  const r = await db.execute(sql`SELECT * FROM ${USERS_TABLE} WHERE email = ${normalizeEmail(email)}`)
  return r.rows.length ? toUser(r.rows[0] as Record<string, unknown>) : null
}

export async function findUserById(db: NodePgDatabase, id: number) {
  const r = await db.execute(sql`SELECT * FROM ${USERS_TABLE} WHERE id = ${id}`)
  return r.rows.length ? toUser(r.rows[0] as Record<string, unknown>) : null
}

/** All accounts with their last successful login, for the Dashboard Users page. */
export async function listUsers(db: NodePgDatabase): Promise<DashboardUserListItem[]> {
  const r = await db.execute(sql`
    SELECT u.id, u.email, u.name, u.role, u.is_active, u.password_changed_at,
           u.created_at, u.created_by, u.updated_at, u.updated_by,
           (SELECT max(a.at) FROM ${ACTIVITY_TABLE} a WHERE a.email = u.email AND a.event = 'login') AS last_login
    FROM ${USERS_TABLE} u
    ORDER BY CASE u.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.email
  `)
  return (r.rows as Record<string, unknown>[]).map((row) => ({
    id: Number(row.id),
    email: String(row.email),
    name: String(row.name ?? ''),
    role: row.role as DashboardRole,
    is_active: Boolean(row.is_active),
    password_changed_at: iso(row.password_changed_at)!,
    created_at: iso(row.created_at)!,
    created_by: (row.created_by as string | null) ?? null,
    updated_at: iso(row.updated_at)!,
    updated_by: (row.updated_by as string | null) ?? null,
    last_login: iso(row.last_login),
  }))
}

export async function createUser(
  db: NodePgDatabase,
  input: { email: string; name: string; role: DashboardRole; password: string },
  by: string,
) {
  const email = normalizeEmail(input.email)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserRuleError(400, 'Enter a valid email address')
  checkPassword(input.password)
  const hash = await hashPassword(input.password)
  try {
    const r = await db.execute(sql`
      INSERT INTO ${USERS_TABLE} (email, name, role, password_hash, created_by, updated_by)
      VALUES (${email}, ${input.name.trim()}, ${input.role}, ${hash}, ${by}, ${by})
      RETURNING *
    `)
    return toUser(r.rows[0] as Record<string, unknown>)
  } catch (err) {
    if ((err as { code?: string }).code === '23505' || (err as { cause?: { code?: string } }).cause?.code === '23505') {
      throw new UserRuleError(409, `${email} already has a dashboard account`)
    }
    throw err
  }
}

async function activeOwnerCount(db: NodePgDatabase) {
  const r = await db.execute(sql`SELECT count(*)::int AS n FROM ${USERS_TABLE} WHERE role = 'owner' AND is_active`)
  return Number((r.rows[0] as { n: number }).n)
}

/**
 * Change name, role or active status. Returns the updated user and a list of
 * what changed (for the activity log). Role changes and disabling sign the
 * user out everywhere.
 */
export async function updateUser(
  db: NodePgDatabase,
  id: number,
  changes: { name?: string; role?: DashboardRole; is_active?: boolean },
  actor: DashboardUser,
) {
  const user = await findUserById(db, id)
  if (!user) throw new UserRuleError(404, 'User not found')

  const roleChanges = changes.role !== undefined && changes.role !== user.role
  const activeChanges = changes.is_active !== undefined && changes.is_active !== user.is_active
  const nameChanges = changes.name !== undefined && changes.name.trim() !== user.name

  if (user.id === actor.id && (roleChanges || activeChanges)) {
    throw new UserRuleError(409, 'You cannot change your own access or disable your own account')
  }
  const losesOwner = user.role === 'owner' && user.is_active &&
    ((roleChanges && changes.role !== 'owner') || (activeChanges && changes.is_active === false))
  if (losesOwner && (await activeOwnerCount(db)) <= 1) {
    throw new UserRuleError(409, 'There must always be at least one active owner')
  }

  const what: string[] = []
  if (nameChanges) what.push(`name "${user.name}" → "${changes.name!.trim()}"`)
  if (roleChanges) what.push(`access ${user.role} → ${changes.role}`)
  if (!nameChanges && !roleChanges && !activeChanges) return { user, what, activeChange: null as boolean | null }

  const r = await db.execute(sql`
    UPDATE ${USERS_TABLE} SET
      name = ${nameChanges ? changes.name!.trim() : user.name},
      role = ${roleChanges ? changes.role! : user.role},
      is_active = ${activeChanges ? changes.is_active! : user.is_active},
      token_version = token_version + ${roleChanges || (activeChanges && changes.is_active === false) ? 1 : 0},
      updated_at = now(),
      updated_by = ${actor.email}
    WHERE id = ${id}
    RETURNING *
  `)
  return {
    user: toUser(r.rows[0] as Record<string, unknown>),
    what,
    activeChange: activeChanges ? changes.is_active! : null,
  }
}

/** Set a new password and sign the user out everywhere. */
export async function setPassword(db: NodePgDatabase, id: number, password: string, by: string) {
  checkPassword(password)
  const hash = await hashPassword(password)
  const r = await db.execute(sql`
    UPDATE ${USERS_TABLE} SET
      password_hash = ${hash},
      token_version = token_version + 1,
      password_changed_at = now(),
      updated_at = now(),
      updated_by = ${by}
    WHERE id = ${id}
    RETURNING *
  `)
  if (!r.rows.length) throw new UserRuleError(404, 'User not found')
  return toUser(r.rows[0] as Record<string, unknown>)
}
