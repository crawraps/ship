import type { Project, Service } from '../project/schema'
import { serviceVariables, type Values } from '../project/variables'
import { type ImageOptions, imageName } from './images'

export interface ComposeOptions extends ImageOptions {
  port: number
  release: string
  secrets: Record<string, string>
}

export interface ComposeService {
  image: string
  pull_policy?: 'never'
  restart: 'no'
  command?: string[]
  labels?: Record<string, string>
  environment?: Record<string, string>
  ports?: string[]
  volumes?: string[]
  configs?: Array<{ source: string; target: string }>
  depends_on?: Record<string, { condition: 'service_healthy' }>
  healthcheck: { test: string[]; interval: string; timeout: string; retries: number; start_period: string; start_interval: string }
}

export interface ComposeFile {
  services: Record<string, ComposeService>
  volumes: Record<string, object>
  configs: { routes: { content: string } }
}

const postgresImage = 'docker.io/library/postgres'
const gatewayImage = 'docker.io/library/traefik:v3.8'

/** The whole project on one machine, as its `test` environment: its services, a database, and a gateway that routes like Coolify's proxy. */
export function composeFile(project: Project, options: ComposeOptions): ComposeFile {
  const values: Values = {
    url: `http://localhost:${options.port}`,
    environment: 'test',
    release: options.release,
    postgresUrl: project.postgres === null ? null : 'postgres://ship:ship@postgres:5432/ship',
    serviceUrl,
    secrets: options.secrets,
  }
  const storages = new Set(project.services.flatMap(service => Object.keys(service.storage)))
  const content = JSON.stringify(routes(project), null, 2)
  const file: ComposeFile = {
    services: {
      ...(project.postgres !== null && { postgres: postgresService(project.postgres) }),
      ...Object.fromEntries(project.services.map((service, index) => [service.name, projectService(project, index, values, options)])),
      gateway: gatewayService(options.port, content),
    },
    volumes: Object.fromEntries([...[...storages].map(name => [storageVolume(name), {}]), ...(project.postgres === null ? [] : [['postgres', {}]])]),
    configs: { routes: { content } },
  }
  return escapeDollars(file) as ComposeFile
}

function projectService(project: Project, index: number, values: Values, options: ImageOptions): ComposeService {
  const service = project.services[index]!
  const before = project.services[index - 1]?.name ?? (project.postgres === null ? null : 'postgres')
  return {
    image: imageName(project, service, options),
    pull_policy: 'never',
    restart: 'no',
    environment: serviceVariables(project, service, values),
    volumes: Object.entries(service.storage).map(([name, path]) => `${storageVolume(name)}:${path}`),
    ...(before && { depends_on: { [before]: { condition: 'service_healthy' } } }),
    healthcheck: healthcheck(['CMD-SHELL', service.health]),
  }
}

function postgresService(version: number): ComposeService {
  return {
    image: `${postgresImage}:${version}-alpine`,
    restart: 'no',
    environment: { POSTGRES_USER: 'ship', POSTGRES_PASSWORD: 'ship', POSTGRES_DB: 'ship' },
    // Version 18 moved the data into a directory of its own below this one.
    volumes: [`postgres:/var/lib/postgresql${version < 18 ? '/data' : ''}`],
    // The first start runs a temporary server that listens on the socket only, so the check goes over the network.
    healthcheck: healthcheck(['CMD', 'pg_isready', '-h', '127.0.0.1', '-U', 'ship', '-d', 'ship']),
  }
}

/** Traefik answers its own health check on port 8080 of the container, which is not published. */
function gatewayService(port: number, content: string): ComposeService {
  return {
    image: gatewayImage,
    restart: 'no',
    command: ['--entrypoints.web.address=:80', '--providers.file.filename=/etc/traefik/routes.yaml', '--ping=true'],
    ports: [`127.0.0.1:${port}:80`],
    // Compose does not notice that the content of a config changed, but it does notice a label.
    labels: { 'ship.routes': new Bun.CryptoHasher('sha256').update(content).digest('hex') },
    configs: [{ source: 'routes', target: '/etc/traefik/routes.yaml' }],
    healthcheck: healthcheck(['CMD', 'traefik', 'healthcheck', '--ping']),
  }
}

/** One route per prefix, as Coolify makes them: Traefik lets the longest rule win. */
function routes(project: Project): object {
  const open = project.services.filter(service => service.public.length > 0)
  return {
    http: {
      routers: Object.fromEntries(open.flatMap(({ name, public: paths }) => paths.map((path, index) => [`${name}-${index}`, { rule: `PathPrefix(\`${path}\`)`, service: name }]))),
      services: Object.fromEntries(open.map(service => [service.name, { loadBalancer: { servers: [{ url: serviceUrl(service) }] } }])),
    },
  }
}

function serviceUrl(service: Service): string {
  return `http://${service.name}:${service.port}`
}

/** Prefixed, so a storage may be called `postgres`. */
function storageVolume(name: string): string {
  return `storage-${name}`
}

function healthcheck(test: string[]): ComposeService['healthcheck'] {
  return { test, interval: '2s', timeout: '5s', retries: 5, start_period: '60s', start_interval: '1s' }
}

/** Compose replaces `$NAME` in every value; `$$` stands for a dollar sign. */
function escapeDollars(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll('$', '$$$$')
  if (Array.isArray(value)) return value.map(escapeDollars)
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, escapeDollars(inner)]))
  return value
}
