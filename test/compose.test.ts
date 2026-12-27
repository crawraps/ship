import { describe, expect, test } from 'bun:test'
import { composeFile } from '../src/local/compose'
import { loadProject } from '../src/project/load'
import { base, projectDirectory } from './helpers'

const options = { registry: null, tag: 'local', port: 8080, release: 'abc', secrets: { KEY: 'a$b${c}' } }

async function compose(yaml: string) {
  return composeFile(await loadProject(await projectDirectory(yaml)), options)
}

const shared = base
  .replace('health: bun healthcheck.ts', 'health: bun healthcheck.ts\n    storage: { blobs: /data/blobs }')
  .replace('health: [/api/health]', '  worker: { port: 4000, health: "true", storage: { blobs: /blobs } }\nhealth: [/api/health]')

describe('a service', () => {
  test('runs the image that was built and stays down when it stops', async () => {
    const { api } = (await compose(base)).services
    expect(api).toMatchObject({ image: 'demo-api:local', pull_policy: 'never', restart: 'no' })
    expect(api).not.toHaveProperty('ports')
  })

  test('is checked with its health command', async () => {
    expect((await compose(base)).services.api?.healthcheck).toEqual({
      test: ['CMD-SHELL', 'bun healthcheck.ts'],
      interval: '2s',
      timeout: '5s',
      retries: 5,
      start_period: '60s',
      start_interval: '1s',
    })
  })

  test('starts after the database and the service before it', async () => {
    const { services } = await compose(shared)
    expect(services.api?.depends_on).toEqual({ postgres: { condition: 'service_healthy' } })
    expect(services.worker?.depends_on).toEqual({ api: { condition: 'service_healthy' } })
  })

  test('receives dollar signs unchanged', async () => {
    expect((await compose(base)).services.api?.environment?.KEY).toBe('a$$b$${c}')
  })

  test('knows the local addresses and is the test environment', async () => {
    const { services } = await compose(
      `${base}\nenv: { URL: "\${url}", API: "\${services.api.url}", WHERE: "\${environment}", WHAT: "\${release}" }\ntest: { env: { ONLY: test } }`,
    )
    expect(services.api?.environment).toMatchObject({
      URL: 'http://localhost:8080',
      API: 'http://api:3000',
      DATABASE_URL: 'postgres://ship:ship@postgres:5432/ship',
      WHERE: 'test',
      WHAT: 'abc',
      ONLY: 'test',
    })
  })

  test('shares a storage with another by its name', async () => {
    const { services, volumes } = await compose(shared)
    expect(services.api?.volumes).toEqual(['storage-blobs:/data/blobs'])
    expect(services.worker?.volumes).toEqual(['storage-blobs:/blobs'])
    expect(Object.keys(volumes)).toEqual(['storage-blobs', 'postgres'])
  })
})

describe('the gateway', () => {
  test('is the only one with a port, on this machine alone', async () => {
    const { services } = await compose(shared)
    expect(services.gateway?.ports).toEqual(['127.0.0.1:8080:80'])
    expect(Object.values(services).filter(service => service.ports)).toHaveLength(1)
  })

  // Traefik lets the longest rule win, so prefixes joined in one rule would beat a longer prefix of another service.
  test('sends each prefix to its service unchanged, by a rule of its own', async () => {
    const file = await compose(base.replace('[/api]', '[/api, /auth]'))
    const { http } = JSON.parse(file.configs.routes.content)
    expect(http.routers).toEqual({
      'api-0': { rule: 'PathPrefix(`/api`)', service: 'api' },
      'api-1': { rule: 'PathPrefix(`/auth`)', service: 'api' },
    })
    expect(http.services).toEqual({ api: { loadBalancer: { servers: [{ url: 'http://api:3000' }] } } })
  })

  // Compose does not recreate a container when the content of its config changes.
  test('is recreated when a route changes, and only then', async () => {
    const labels = async (yaml: string) => (await compose(yaml)).services.gateway?.labels
    expect(await labels(base)).toEqual((await labels(base.replace('KEY:', 'OTHER: "1", KEY:')))!)
    expect(await labels(base)).not.toEqual((await labels(base.replace('[/api]', '[/api, /new]')))!)
    expect(await labels(base)).not.toEqual((await labels(base.replace('port: 3000', 'port: 3001')))!)
  })

  test('leaves out services without public paths', async () => {
    const { http } = JSON.parse((await compose(shared)).configs.routes.content)
    expect(Object.keys(http.services)).toEqual(['api'])
  })
})

describe('postgres', () => {
  test('is missing when the project has none', async () => {
    const file = await compose(base.replace('postgres: 17\n', '').replace('DATABASE_URL: "${postgres.url}", ', ''))
    expect(file.services).not.toHaveProperty('postgres')
    expect(file.volumes).toEqual({})
    expect(file.services.api).not.toHaveProperty('depends_on')
  })

  test('is checked over the network, which its first start does not answer yet', async () => {
    expect((await compose(base)).services.postgres?.healthcheck?.test).toEqual(['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'ship', '-d', 'ship'])
  })

  test.each([
    [17, '/var/lib/postgresql/data'],
    [18, '/var/lib/postgresql'],
  ])('version %d keeps its data where its image does', async (version, path) => {
    const { postgres } = (await compose(base.replace('postgres: 17', `postgres: ${version}`))).services
    expect(postgres?.image).toBe(`docker.io/library/postgres:${version}-alpine`)
    expect(postgres?.volumes).toEqual([`postgres:${path}`])
  })
})
