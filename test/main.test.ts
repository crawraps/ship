import { expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from '../src/run'
import { base, projectDirectory, temporaryDirectory } from './helpers'

const main = join(import.meta.dir, '../src/main.ts')

async function ship(args: string[], directory: string) {
  return run([main, ...args], { cwd: directory, env: { XDG_STATE_HOME: await temporaryDirectory(), GITHUB_ACTIONS: '' } })
}

test('reports a missing ship.yaml as one JSON object', async () => {
  const directory = await temporaryDirectory()
  const { status, stdout } = await ship(['check', '--json'], directory)
  expect(status).toBe(2)
  expect(stdout).toBe(`{"ok":false,"failure":"usage","message":"No ship.yaml in ${directory}"}\n`)
})

test('keeps the output of a check out of the JSON', async () => {
  const { status, stdout, stderr } = await ship(['check', '--json'], await projectDirectory(`${base}\ncheck: echo from the check`))
  expect(status).toBe(0)
  expect(stdout).toBe('{"ok":true}\n')
  expect(stderr).toContain('from the check')
})

test('exits with 1 when the check fails', async () => {
  const { status, stderr } = await ship(['check'], await projectDirectory(`${base}\ncheck: exit 7`))
  expect(status).toBe(1)
  expect(stderr).toContain('exit 7')
})

test('puts the reason on the page of a GitHub run', async () => {
  const directory = await projectDirectory(`${base}\ncheck: sh -c 'exit 7' 100%`)
  const { stderr } = await run([main, 'check'], { cwd: directory, env: { GITHUB_ACTIONS: 'true' } })
  expect(stderr).toContain("::error title=ship check::`sh -c 'exit 7' 100%25` failed with code 7\n")
  const invalid = await run([main, 'check'], { cwd: await projectDirectory('name: demo'), env: { GITHUB_ACTIONS: 'true' } })
  expect(invalid.stderr).toMatch(/::error title=ship check::ship.yaml is not valid:%0A.*%0A/)
})

test('takes the project from --directory', async () => {
  const directory = await projectDirectory(base)
  const { status, stdout } = await ship(['bake', '--directory', directory, '--registry', 'ghcr.io/owner', '--tag', 'abc'], await temporaryDirectory())
  expect(status).toBe(0)
  expect((await Bun.file(stdout.trim()).json()).target.api.tags).toEqual(['ghcr.io/owner/demo-api:abc'])
})

test("is not affected by the project's settings for Bun", async () => {
  const directory = await projectDirectory(`${base}\ncheck: echo "[$FROM_ENV_FILE]"`)
  await writeFile(join(directory, 'bunfig.toml'), 'preload = ["not-installed"]')
  await writeFile(join(directory, '.env'), 'FROM_ENV_FILE=production')
  const { status, stderr } = await ship(['check'], directory)
  expect(status).toBe(0)
  expect(stderr).toContain('[]')
})

test('lists the commands for an unknown one', async () => {
  const { status, stderr } = await ship(['shp'], await temporaryDirectory())
  expect(status).toBe(2)
  for (const command of ['shp', 'check', 'bake', 'up', 'logs', 'down']) expect(stderr).toContain(command)
})

test.each([
  ['an unknown option', ['check', '--tag', 'x']],
  ['a port that is not one', ['up', '--port', '80a']],
  ['an unknown cache', ['bake', '--cache', 'disk']],
  ['an extra argument', ['check', 'api']],
  ['logs of an unknown service', ['logs', 'nope']],
  ['logs of a project that is not started', ['logs']],
])('refuses %s', async (_, args) => {
  const { status, stderr } = await ship(args, await projectDirectory(base))
  expect(status).toBe(2)
  expect(stderr).not.toContain('    at ')
})

test('explains itself', async () => {
  const { status, stdout } = await ship(['--help'], await temporaryDirectory())
  expect(status).toBe(0)
  expect(stdout).toContain('ship up')
})
