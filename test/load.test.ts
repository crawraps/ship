import { describe, expect, test } from 'bun:test'
import { loadProject } from '../src/project/load'
import { base, failureOf, projectDirectory, temporaryDirectory } from './helpers'

async function load(yaml: string) {
  return loadProject(await projectDirectory(yaml))
}

/** The message of the `usage` error that this ship.yaml ends with. */
async function problem(yaml: string): Promise<string> {
  const error = await failureOf(load(yaml))
  expect(error.failure).toBe('usage')
  return error.message
}

describe('reads ship.yaml', () => {
  test('with every default filled in', async () => {
    const directory = await projectDirectory(base)
    expect(await loadProject(directory)).toEqual({
      name: 'demo',
      kind: 'service',
      directory,
      domain: 'demo.example.com',
      check: null,
      apt: [],
      postgres: 17,
      services: [
        {
          name: 'api',
          dockerfile: 'Dockerfile',
          target: null,
          port: 3000,
          public: ['/api'],
          health: 'bun healthcheck.ts',
          fingerprint: null,
          overlap: true,
          storage: {},
          env: { DATABASE_URL: '${postgres.url}', KEY: '${secrets.KEY}' },
        },
      ],
      health: ['/api/health'],
      env: {},
      overrides: { test: { domain: null, env: {}, services: {} }, prod: { domain: null, env: {}, services: {} } },
      secrets: { KEY: { generate: 'random' } },
    })
  })

  test('keeping the order of services', async () => {
    const project = await load(`
name: demo
kind: service
domain: demo.example.com
services:
  web: { port: 1, health: "true" }
  api: { port: 2, health: "true" }
  auth: { port: 3, health: "true" }
health: [/]
`)
    expect(project.services.map(service => service.name)).toEqual(['web', 'api', 'auth'])
  })

  test('with overrides for one environment', async () => {
    const project = await load(`${base}
prod: { domain: www.example.com, env: { A: "1" }, services: { api: { env: { B: "2" } } } }`)
    expect(project.overrides.prod).toEqual({ domain: 'www.example.com', env: { A: '1' }, services: { api: { B: '2' } } })
  })

  test('with one storage used by two services', async () => {
    const project = await load(
      base.replace(
        'health: [/api/health]',
        `  worker: { port: 3000, health: "true", storage: { files: /data/files } }
health: [/api/health]`,
      ),
    )
    expect(project.services[1]?.storage).toEqual({ files: '/data/files' })
  })
})

describe('refuses', () => {
  test('a number without quotes', async () => {
    const message = await problem(base.replace('env: {', 'env: { COUNT: 1,'))
    expect(message).toContain('services.api.env.COUNT')
    expect(message).toContain('quote it')
  })

  test('a boolean without quotes', async () => {
    const message = await problem(`${base}\nenv: { DEBUG: true }`)
    expect(message).toContain('env.DEBUG')
    expect(message).toContain('quote it')
  })

  test('unknown references, all at once', async () => {
    const message = await problem(`${base}
env: { A: "\${secrets.NOPE}", B: "\${services.nope.url}" }
prod: { env: { C: "\${nope}" } }`)
    for (const part of ['env.A', '${secrets.NOPE}', 'env.B', '${services.nope.url}', 'prod.env.C', '${nope}']) expect(message).toContain(part)
  })

  test('a reference that is not closed', async () => {
    expect(await problem(`${base}\nenv: { A: "\${url" }`)).toContain('env.A')
  })

  test('postgres.url without postgres', async () => {
    const message = await problem(base.replace('postgres: 17\n', ''))
    expect(message).toContain('services.api.env.DATABASE_URL')
    expect(message).toContain('postgres')
  })

  test('a health command that Coolify would refuse', async () => {
    const message = await problem(base.replace('bun healthcheck.ts', `'node -e "x"'`))
    expect(message).toContain('services.api.health')
    expect(message).toContain('quotes')
  })

  test('one prefix in two services', async () => {
    const message = await problem(base.replace('health: [/api/health]', '  other: { port: 1, health: "true", public: [/api] }\nhealth: [/api/health]'))
    expect(message).toContain('api')
    expect(message).toContain('other')
    expect(message).toContain('/api')
  })

  test.each(['postgres', 'gateway', 'default'])('a service named %s', async name => {
    const message = await problem(base.replace('  api:', `  ${name}:`))
    expect(message).toContain(`services.${name}`)
    expect(message).toContain('reserved')
  })

  test.each(['{}', '{ generate: random, sample: x }'])('a secret given as %s', async source => {
    expect(await problem(base.replace('{ generate: random }', source))).toContain('secrets.KEY')
  })

  test('an unknown key', async () => {
    expect(await problem(base.replace('port: 3000', 'port: 3000\n    prots: 1'))).toContain('prots')
  })

  test('an override for an unknown service', async () => {
    expect(await problem(`${base}\ntest: { services: { nope: { env: {} } } }`)).toContain('nope')
  })

  test('a file without services', async () => {
    expect(await problem('name: demo\nkind: service\ndomain: demo.example.com\nservices: {}\nhealth: [/]')).toContain('services')
  })

  test('an apt package that is an option', async () => {
    expect(await problem(`${base}\napt: [--allow-unauthenticated]`)).toContain('apt')
  })

  test('text that is not YAML', async () => {
    expect(await problem('name: [')).toContain('ship.yaml')
  })

  test('an empty file', async () => {
    expect(await problem('')).toContain('ship.yaml')
  })

  test('a directory without ship.yaml', async () => {
    const directory = await temporaryDirectory()
    const error = await failureOf(loadProject(directory))
    expect(error.failure).toBe('usage')
    expect(error.message).toBe(`No ship.yaml in ${directory}`)
  })
})
