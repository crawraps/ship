import { beforeEach, expect, test } from 'bun:test'
import { appendFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { localSecrets, stateDirectory } from '../src/local/state'
import { loadProject } from '../src/project/load'
import type { Project } from '../src/project/schema'
import { run } from '../src/run'
import { failureOf, projectDirectory, temporaryDirectory } from './helpers'

beforeEach(async () => {
  process.env.XDG_STATE_HOME = await temporaryDirectory()
})

async function project(secrets: string): Promise<Project> {
  return loadProject(
    await projectDirectory(`
name: demo
kind: service
domain: demo.example.com
services: { api: { port: 1, health: "true" } }
health: [/]
secrets: ${secrets}`),
  )
}

test('makes a different random secret for each name', async () => {
  const secrets = await localSecrets(await project('{ A: { generate: random }, B: { generate: random } }'), run)
  expect(secrets.A).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(secrets.B).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(secrets.A).not.toBe(secrets.B)
})

test('takes what a command in the project prints', async () => {
  const loaded = await project('{ A: { generate: cat value.txt } }')
  await appendFile(join(loaded.directory, 'value.txt'), 'hello\n')
  expect(await localSecrets(loaded, run)).toEqual({ A: 'hello' })
})

test('names the secret whose command fails, without what it printed', async () => {
  const error = await failureOf(localSecrets(await project('{ A: { generate: echo half-a-key && echo oops >&2 && exit 3 } }'), run))
  expect(error.failure).toBe('project')
  expect(error.message).toContain('A')
  expect(error.message).toContain('oops')
  expect(error.message).not.toContain('half-a-key')
})

test('refuses an empty secret', async () => {
  const error = await failureOf(localSecrets(await project('{ A: { generate: "true" } }'), run))
  expect(error.failure).toBe('project')
  expect(error.message).toContain('A')
})

test('keeps generated secrets, adds new ones and follows changed samples', async () => {
  const first = await localSecrets(await project('{ A: { generate: random }, B: { sample: one } }'), run)
  const second = await localSecrets(await project('{ A: { generate: random }, B: { sample: two }, C: { generate: random } }'), run)
  expect(first.B).toBe('one')
  expect(second.A).toBe(first.A!)
  expect(second.B).toBe('two')
  expect(second.C).toHaveLength(43)
})

test('lets only the owner read them', async () => {
  const loaded = await project('{ A: { generate: random } }')
  await localSecrets(loaded, run)
  const directory = await stateDirectory(loaded)
  expect(directory).toBe(join(process.env.XDG_STATE_HOME!, 'ship', 'demo'))
  expect((await stat(directory)).mode & 0o777).toBe(0o700)
  expect((await stat(join(directory, 'secrets.json'))).mode & 0o777).toBe(0o600)
})
