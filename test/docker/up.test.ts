import { afterEach, expect, setDefaultTimeout, test } from 'bun:test'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from '../../src/run'
import { temporaryDirectory } from '../helpers'

setDefaultTimeout(300_000)

const main = join(import.meta.dir, '../../src/main.ts')
const url = 'http://localhost:8090'

interface Example {
  directory: string
  name: string
  state: string
  ship: (...args: string[]) => ReturnType<typeof run>
}

const started: Example[] = []
afterEach(async () => {
  for (const example of started.splice(0)) await example.ship('down', '--data')
})

/** A copy of the example under a name of its own, with parts of its ship.yaml replaced. */
async function example(replacements: Record<string, string> = {}): Promise<Example> {
  const directory = join(await temporaryDirectory(), 'example')
  await cp(join(import.meta.dir, '../../example'), directory, { recursive: true })
  const name = `ship-test-${crypto.randomUUID().slice(0, 8)}`
  let yaml = await readFile(join(directory, 'ship.yaml'), 'utf8')
  for (const [from, to] of Object.entries({ ...replacements, 'name: ship-example': `name: ${name}` })) {
    expect(yaml).toContain(from)
    yaml = yaml.replace(from, () => to)
  }
  await writeFile(join(directory, 'ship.yaml'), yaml)
  const state = await temporaryDirectory()
  const copy = { directory, name, state, ship: (...args: string[]) => run([main, ...args], { cwd: directory, env: { XDG_STATE_HOME: state, GITHUB_SHA: 'abc' }, show: 'stderr' }) }
  started.push(copy)
  return copy
}

function up(copy: Example, ...args: string[]) {
  return copy.ship('up', '--port', '8090', ...args)
}

const addNote = (text: string) => fetch(`${url}/api/notes`, { method: 'POST', body: JSON.stringify({ text }) })
const notes = async () => (await fetch(`${url}/api/notes`)).json()

test('starts the project behind one address and keeps its data', async () => {
  const copy = await example({ 'ECHO: "nothing"': 'ECHO: "a$b${url} $$"' })
  const first = await up(copy, '--json')
  expect(first.status).toBe(0)
  expect(JSON.parse(first.stdout)).toEqual({ ok: true, url, services: ['api', 'web'] })
  expect(await (await fetch(url)).text()).toContain('It runs')
  expect(await (await fetch(`${url}/api/health`)).json()).toEqual({ environment: 'test', release: 'abc' })
  expect(await (await fetch(`${url}/api/echo`)).text()).toBe(`a$b${url} $$`)

  expect((await addNote('hello')).status).toBe(201)
  expect((await copy.ship('down')).status).toBe(0)
  expect((await up(copy, '--no-build')).status).toBe(0)
  expect(await notes()).toEqual({ database: ['hello'], storage: ['hello'] })
})

test('names the service that stops at its start', async () => {
  const { status, stderr } = await up(await example({ 'FAIL: ""': 'FAIL: start' }))
  expect(status).toBe(1)
  expect(stderr).toContain('api exited with code 1')
  expect(stderr).toContain('FAIL is start')
})

test('names the service that never becomes healthy', async () => {
  const { status, stderr } = await up(await example({ 'FAIL: ""': 'FAIL: health' }))
  expect(status).toBe(1)
  expect(stderr).toContain('api is running but not healthy')
  expect(stderr).toContain('It said: /api/health answered 500')
})

test('names a public path that is missing', async () => {
  const { status, stderr } = await up(await example({ 'health: [/, /api/health]': 'health: [/, /api/nope]' }))
  expect(status).toBe(1)
  expect(stderr).toContain('/api/nope answered 404')
  expect(stderr).toContain('Last output of api:')
})

test('follows a route that changed since the last start', async () => {
  const copy = await example()
  expect((await up(copy)).status).toBe(0)
  const file = join(copy.directory, 'ship.yaml')
  await writeFile(file, (await readFile(file, 'utf8')).replace('public: [/api]', 'public: [/api, /new]'))
  expect((await up(copy, '--no-build')).status).toBe(0)
  // The API's own 404, not the web server's page
  expect(await (await fetch(`${url}/new`)).text()).toBe('Not found')
})

test('starts on a database that is newer than the version', async () => {
  const copy = await example()
  expect((await up(copy)).status).toBe(0)
  const compose = ['docker', 'compose', '--project-name', `ship-${copy.name}`, '--file', join(copy.state, 'ship', copy.name, 'compose.json')]
  const added = await run([...compose, 'exec', '-T', 'postgres', 'psql', '-U', 'ship', '-d', 'ship', '-c', "insert into migrations (name) values ('999_future')"])
  expect(added.status).toBe(0)
  expect((await run([...compose, 'restart', 'api'])).status).toBe(0)
  expect((await up(copy, '--no-build')).status).toBe(0)
  expect((await copy.ship('logs', 'api')).stdout).toContain('does not know 999_future')
})

test('does not blame the project for a taken port', async () => {
  const other = Bun.serve({ hostname: '127.0.0.1', port: 8090, fetch: () => new Response() })
  try {
    const { status, stderr } = await up(await example())
    expect(status).toBe(3)
    expect(stderr).toContain('8090')
  } finally {
    await other.stop(true)
  }
})
