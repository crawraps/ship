import type { SQL } from 'bun'

export interface Migration {
  name: string
  sql: string
}

const lock = 7_446_770

/**
 * Runs the migrations this database has not seen, all of them or none.
 * A database may already have migrations that this version does not know, after a deploy that was undone: the service starts anyway,
 * which works because every migration keeps the version before it working.
 */
export async function migrate(sql: SQL, migrations: Migration[]): Promise<void> {
  await sql.begin(async transaction => {
    // Two copies may start at once during a deploy.
    await transaction`select pg_advisory_xact_lock(${lock})`
    await transaction`create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())`
    const applied = (await transaction`select name from migrations order by name`).map((row: { name: string }) => row.name)
    const unknown = applied.filter((name: string) => !migrations.some(migration => migration.name === name))
    if (unknown.length > 0) console.warn(`The database is newer than this version, which does not know ${unknown.join(', ')}`)
    for (const migration of migrations) {
      if (applied.includes(migration.name)) continue
      await transaction.unsafe(migration.sql)
      await transaction`insert into migrations (name) values (${migration.name})`
      console.log(`Migrated ${migration.name}`)
    }
  })
}
