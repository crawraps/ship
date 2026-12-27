import { expect, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { check } from '../src/check'
import { loadProject } from '../src/project/load'
import { base, failureOf, projectDirectory } from './helpers'

/** Runs `check` in a project with these files and returns what it started. */
async function commandsOf({
  yaml = '',
  files = [],
  install = true,
  failing = '',
}: {
  yaml?: string
  files?: string[]
  install?: boolean
  failing?: string
} = {}): Promise<string[]> {
  const directory = await projectDirectory(`${base}\ncheck: make test\n${yaml}`)
  for (const file of files) await writeFile(join(directory, file), '{}')
  const commands: string[] = []
  await check(
    await loadProject(directory),
    { install },
    {
      run: async (command, options) => {
        expect(options?.cwd).toBe(directory)
        commands.push(command.join(' '))
        return { status: failing && command.join(' ').includes(failing) ? 1 : 0, stdout: '', stderr: '' }
      },
      log: () => {},
    },
  )
  return commands
}

test('installs from the lockfile of Bun', async () => {
  expect(await commandsOf({ files: ['package.json', 'bun.lock'] })).toEqual(['bun install --frozen-lockfile', 'sh -c make test'])
})

test('installs from the lockfile of npm', async () => {
  expect(await commandsOf({ files: ['package.json', 'package-lock.json'] })).toEqual(['npm ci', 'sh -c make test'])
})

test('installs the apt packages first', async () => {
  expect(await commandsOf({ yaml: 'apt: [ffmpeg, zip]', files: ['package.json', 'bun.lock'] })).toEqual([
    'sudo apt-get update',
    'sudo apt-get install -y --no-install-recommends ffmpeg zip',
    'bun install --frozen-lockfile',
    'sh -c make test',
  ])
})

test('installs nothing without --install', async () => {
  expect(await commandsOf({ yaml: 'apt: [ffmpeg]', files: ['package.json', 'bun.lock'], install: false })).toEqual(['sh -c make test'])
})

test('installs nothing for a project without package.json', async () => {
  expect(await commandsOf()).toEqual(['sh -c make test'])
})

test('refuses dependencies without a lockfile', async () => {
  const error = await failureOf(commandsOf({ files: ['package.json'] }))
  expect(error.failure).toBe('project')
  expect(error.message).toContain('lockfile')
})

test.each([
  ['make test', 'project'],
  ['bun install', 'project'],
  ['apt-get', 'system'],
])('a failing `%s` is a %s failure', async (failing, failure) => {
  const error = await failureOf(commandsOf({ yaml: 'apt: [zip]', files: ['package.json', 'bun.lock'], failing }))
  expect(error.failure).toBe(failure as typeof error.failure)
})
