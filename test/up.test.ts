import { beforeEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { down, up } from '../src/local/up'
import { loadProject } from '../src/project/load'
import type { RunResult } from '../src/run'
import { base, failureOf, projectDirectory, temporaryDirectory } from './helpers'

interface Container {
  ID?: string
  Service: string
  State: string
  Health: string
  ExitCode: number
}

const healthy = (service: string): Container => ({ Service: service, State: 'running', Health: 'healthy', ExitCode: 0 })
const everyoneHealthy = [healthy('postgres'), healthy('api'), healthy('gateway')]
const options = { registry: null, tag: 'local', port: 8080, build: true, release: 'local' }

let state: string
beforeEach(async () => {
  state = await temporaryDirectory()
  process.env.XDG_STATE_HOME = state
})

/** Docker as `ship` sees it: what each command ends with, and what `ps` says about the containers. */
function docker({ containers = everyoneHealthy, build = 0, start = 0, daemon = 0, list = 0, stderr = '' } = {}) {
  const commands: string[][] = []
  const run = async (command: string[]): Promise<RunResult> => {
    commands.push(command)
    const done = (status = 0, stdout = ''): RunResult => ({ status, stdout, stderr })
    if (command.includes('bake')) return done(build)
    if (command.includes('info')) return done(daemon)
    if (command.includes('up')) return done(start)
    if (command.includes('ps')) return done(list, containers.map(container => JSON.stringify(container)).join('\n'))
    if (command.includes('logs')) return done(0, 'last words')
    if (command.includes('inspect')) return done(0, 'wget: not found\n')
    return done()
  }
  return { commands, run }
}

/** Answers with one status after another, then keeps the last. */
function site(...statuses: number[]) {
  const requested: string[] = []
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    requested.push(url)
    expect(init?.redirect).toBe('manual')
    return new Response(null, { status: statuses.length > 1 ? statuses.shift() : statuses[0] })
  }
  return { requested, fetch }
}

async function start(
  run: ReturnType<typeof docker>['run'],
  fetch: ReturnType<typeof site>['fetch'],
  extra: { build?: boolean; patienceMs?: number; log?: (line: string) => void } = {},
) {
  const project = await loadProject(await projectDirectory(base))
  return up(project, { ...options, build: extra.build ?? true }, { run, fetch, log: extra.log ?? (() => {}), patienceMs: extra.patienceMs ?? 0 })
}

describe('up', () => {
  test('builds, starts, waits and requests the paths', async () => {
    const { commands, run } = docker()
    const { requested, fetch } = site(200)
    expect(await start(run, fetch)).toEqual({ url: 'http://localhost:8080', services: ['api'] })
    expect(commands[0]).toEqual(['docker', 'buildx', 'bake', '--file', join(state, 'ship/demo/bake.json'), '--load'])
    expect(commands[1]).toEqual([
      ...['docker', 'compose', '--project-name', 'ship-demo', '--file', join(state, 'ship/demo/compose.json')],
      ...['up', '--detach', '--wait', '--wait-timeout', '300', '--remove-orphans'],
    ])
    expect(requested).toEqual(['http://localhost:8080/api/health'])
    expect((await Bun.file(join(state, 'ship/demo/compose.json')).json()).services.api.image).toBe('demo-api:local')
  })

  test('skips the build when the images are there', async () => {
    const { commands, run } = docker()
    await start(run, site(200).fetch, { build: false })
    expect(commands.some(command => command.includes('bake'))).toBe(false)
  })

  test('waits for a path that does not answer yet', async () => {
    const { requested, fetch } = site(502, 200)
    await start(docker().run, fetch, { patienceMs: 5000 })
    expect(requested).toHaveLength(2)
  })
})

test('a failed up points to the containers it leaves', async () => {
  const lines: string[] = []
  await failureOf(start(docker().run, site(500).fetch, { log: line => lines.push(line) }))
  expect(lines.at(-1)).toContain('ship logs')
  expect(lines.at(-1)).toContain('ship down')
})

describe("up blames the project's", () => {
  async function blame(run: ReturnType<typeof docker>['run'], fetch = site(200).fetch): Promise<string> {
    const error = await failureOf(start(run, fetch))
    expect(error.failure).toBe('project')
    return error.message
  }

  test('build', async () => {
    expect(await blame(docker({ build: 1 }).run)).toContain('build')
  })

  test('service that exits, with its last output', async () => {
    const { commands, run } = docker({ start: 1, containers: [healthy('postgres'), { Service: 'api', State: 'exited', Health: '', ExitCode: 1 }] })
    const message = await blame(run)
    expect(message).toContain('api exited with code 1')
    expect(message).toContain('last words')
    expect(commands.find(command => command.includes('logs'))?.slice(-4)).toEqual(['--no-color', '--tail', '50', 'api'])
  })

  test('service that never becomes healthy, with what its check said', async () => {
    const message = await blame(docker({ start: 1, containers: [healthy('postgres'), { Service: 'api', State: 'running', Health: 'unhealthy', ExitCode: 0 }] }).run)
    expect(message).toContain('api is running but not healthy')
    expect(message).toContain('bun healthcheck.ts')
    expect(message).toContain('wget: not found')
  })

  test('service that is still starting when the time is up', async () => {
    const containers = [healthy('postgres'), { Service: 'api', State: 'running', Health: 'starting', ExitCode: 0 }, healthy('gateway')]
    expect(await blame(docker({ start: 1, containers }).run)).toContain('api is running but not healthy')
  })

  test('service that exits after it was healthy', async () => {
    const containers = [healthy('postgres'), { Service: 'api', State: 'exited', Health: '', ExitCode: 137 }, healthy('gateway')]
    expect(await blame(docker({ containers }).run)).toContain('api exited with code 137')
  })

  test.each([404, 502, 302])('path that answers %d', async status => {
    expect(await blame(docker().run, site(status).fetch)).toContain(`/api/health answered ${status}`)
  })

  test('path that fails, with the last output of the service behind it', async () => {
    const { commands, run } = docker()
    expect(await blame(run, site(500).fetch)).toContain('Last output of api:\nlast words')
    expect(commands.find(command => command.includes('logs'))?.at(-1)).toBe('api')
  })

  test('path that does not answer', async () => {
    const message = await blame(docker().run, async () => {
      throw new Error('ConnectionRefused')
    })
    expect(message).toContain('/api/health did not answer')
  })
})

describe('up blames the system', () => {
  async function blame(run: ReturnType<typeof docker>['run']): Promise<string> {
    const error = await failureOf(start(run, site(200).fetch))
    expect(error.failure).toBe('system')
    return error.message
  }

  test('for a Docker that does not run', async () => {
    expect(await blame(docker({ build: 1, daemon: 1, stderr: 'Cannot connect to the Docker daemon' }).run)).toContain('Cannot connect to the Docker daemon')
  })

  test('for a taken port, although a service is still starting', async () => {
    const containers = [
      healthy('postgres'),
      { Service: 'api', State: 'running', Health: 'starting', ExitCode: 0 },
      { Service: 'gateway', State: 'created', Health: '', ExitCode: 0 },
    ]
    expect(await blame(docker({ start: 1, containers, stderr: 'port is already allocated' }).run)).toContain('port is already allocated')
  })

  test('for containers it cannot list', async () => {
    expect(await blame(docker({ list: 1, containers: [], stderr: 'lost the daemon' }).run)).toContain('lost the daemon')
  })

  test('for a container that is gone after the start', async () => {
    expect(await blame(docker({ containers: [healthy('postgres'), healthy('gateway')] }).run)).toContain('api')
  })

  test('for a database that does not start', async () => {
    expect(await blame(docker({ start: 1, containers: [{ Service: 'postgres', State: 'exited', Health: '', ExitCode: 1 }] }).run)).toContain('postgres')
  })
})

describe('down', () => {
  const tools = (run: ReturnType<typeof docker>['run']) => ({ run, log: () => {} })

  test('stops the containers and keeps the data', async () => {
    const project = await loadProject(await projectDirectory(base))
    await start(docker().run, site(200).fetch)
    const { commands, run } = docker()
    await down(project, { data: false }, tools(run))
    expect(commands[0]?.slice(-2)).toEqual(['down', '--remove-orphans'])
    expect(await Bun.file(join(state, 'ship/demo/secrets.json')).exists()).toBe(true)
  })

  test('removes the volumes and the secrets together', async () => {
    const project = await loadProject(await projectDirectory(base))
    await start(docker().run, site(200).fetch)
    const { commands, run } = docker()
    await down(project, { data: true }, tools(run))
    expect(commands[0]?.slice(-3)).toEqual(['down', '--remove-orphans', '--volumes'])
    expect(await Bun.file(join(state, 'ship/demo/secrets.json')).exists()).toBe(false)
  })

  test('has nothing to do for a project that was never started', async () => {
    const { commands, run } = docker()
    await down(await loadProject(await projectDirectory(base)), { data: false }, tools(run))
    expect(commands).toEqual([])
  })
})
