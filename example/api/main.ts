import { appendFile, readFile } from 'node:fs/promises'
import { SQL } from 'bun'
import { migrate } from './migrate'

const { DATABASE_URL, TOKEN, ECHO = '', FAIL, ENVIRONMENT, RELEASE } = process.env
if (!DATABASE_URL || !TOKEN) throw new Error('DATABASE_URL and TOKEN are required')
if (FAIL === 'start') throw new Error('FAIL is start')

const file = '/data/files/notes.txt'
const sql = new SQL(DATABASE_URL)
await migrate(sql, [{ name: '001_notes', sql: 'create table notes (id bigint generated always as identity primary key, text text not null)' }])

const server = Bun.serve({
  hostname: '0.0.0.0',
  port: 3000,
  routes: {
    '/api/health': async () => {
      await sql`select 1`
      return Response.json({ environment: ENVIRONMENT, release: RELEASE }, { status: FAIL === 'health' ? 500 : 200 })
    },
    '/api/echo': () => new Response(ECHO),
    '/api/notes': {
      // Each note is kept twice, in the database and in the storage, so that a backup of either can be checked.
      GET: async () => {
        const rows: Array<{ text: string }> = await sql`select text from notes order by id`
        const stored = await readFile(file, 'utf8').catch(() => '')
        return Response.json({ database: rows.map(row => row.text), storage: stored.split('\n').filter(Boolean) })
      },
      POST: async request => {
        const { text } = (await request.json()) as { text?: unknown }
        if (typeof text !== 'string' || !text || text.includes('\n')) return Response.json({ error: 'text must be one line' }, { status: 400 })
        await sql`insert into notes (text) values (${text})`
        await appendFile(file, `${text}\n`)
        return new Response(null, { status: 201 })
      },
    },
  },
  fetch: () => new Response('Not found', { status: 404 }),
})
console.log(`api ${RELEASE} answers on port ${server.port}`)

// Without it the process ignores the signal as the first one in its container, and every stop takes until it is killed.
process.on('SIGTERM', async () => {
  await server.stop()
  await sql.close()
  process.exit(0)
})
