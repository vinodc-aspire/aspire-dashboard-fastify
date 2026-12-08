/**
 * One-time move of the accounts in the DASHBOARD_USERS env var into the
 * dashboard.users table (sql/002_dashboard_users.sql must have run first).
 * Password hashes are copied as they are, so everyone keeps their password.
 * Accounts already in the table are left untouched. Safe to re-run.
 *
 *   npx tsx scripts/import-dashboard-users.ts           # dry run
 *   npx tsx scripts/import-dashboard-users.ts --apply   # write
 */
import * as dotenv from 'dotenv'
import { Pool } from 'pg'

dotenv.config()

const apply = process.argv.includes('--apply')
const schema = process.env.DASHBOARD_SCHEMA || 'dashboard'
if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('bad DASHBOARD_SCHEMA')

interface EnvAccount { email: string; hash: string; role: string }

async function main() {
  const raw = process.env.DASHBOARD_USERS
  if (!raw) throw new Error('DASHBOARD_USERS is not set: nothing to import')
  const accounts = JSON.parse(raw) as EnvAccount[]

  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    for (const a of accounts) {
      const email = a.email.trim().toLowerCase()
      const local = email.split('@')[0]
      const name = local.charAt(0).toUpperCase() + local.slice(1)
      if (!a.hash?.startsWith('$2') || !['owner', 'admin', 'viewer'].includes(a.role)) {
        throw new Error(`invalid entry for ${email}`)
      }
      const r = await client.query(
        `INSERT INTO ${schema}.users (email, name, role, password_hash, created_by, updated_by)
         VALUES ($1, $2, $3, $4, 'import from DASHBOARD_USERS', 'import from DASHBOARD_USERS')
         ON CONFLICT (email) DO NOTHING
         RETURNING id`,
        [email, name, a.role, a.hash],
      )
      console.log(`${r.rowCount ? 'added  ' : 'exists '} ${email} (${a.role}, name "${name}")`)
    }
    await client.query(apply ? 'COMMIT' : 'ROLLBACK')
    console.log(apply ? 'Committed.' : 'Dry run: rolled back. Re-run with --apply to write.')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
    await pool.end()
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
