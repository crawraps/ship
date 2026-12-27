import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ShipError } from '../errors'
import type { Project } from '../project/schema'
import type { Run } from '../run'
import { composeFile } from './compose'
import { composeCommand, expectHealthy, findFailure, lastOutput, wasStarted } from './containers'
import { bakeFile, type ImageOptions } from './images'
import { localSecrets, stateDirectory } from './state'

export interface UpOptions extends ImageOptions {
  port: number
  build: boolean
  release: string
}

export interface Tools {
  run: Run
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  log: (line: string) => void
  /** How long a path may take to answer 2xx. */
  patienceMs: number
}

const pauseMs = 1000
const requestTimeoutMs = 5000

/** Starts the whole project from its images; succeeds when every container is healthy and every health path answers 2xx. */
export async function up(project: Project, options: UpOptions, { run, fetch, log, patienceMs }: Tools): Promise<{ url: string; services: string[] }> {
  const directory = await stateDirectory(project)
  const secrets = await localSecrets(project, run)
  if (options.build) await build(project, await writeBakeFile(project, { ...options, cache: null }), run, log)

  await writeFile(join(directory, 'compose.json'), JSON.stringify(composeFile(project, { ...options, secrets }), null, 2), { mode: 0o600 })
  const compose = composeCommand(project, directory)
  const url = `http://localhost:${options.port}`
  try {
    log(`Starting ${project.services.map(service => service.name).join(', ')}`)
    await start(project, compose, run)
    await requestPaths(project, url, compose, { run, fetch, patienceMs })
  } catch (error) {
    log('\nThe containers are left as they are: `ship logs` prints what they wrote, `ship down` removes them.')
    throw error
  }
  return { url, services: project.services.map(service => service.name) }
}

async function start(project: Project, compose: string[], run: Run): Promise<void> {
  const { status, stderr } = await run([...compose, 'up', '--detach', '--wait', '--wait-timeout', '300', '--remove-orphans'], { show: 'stderr' })
  if (status !== 0) throw (await findFailure(project, compose, run)) ?? new ShipError('system', `Docker Compose could not start the project:\n${stderr.trim()}`)
}

async function requestPaths(project: Project, url: string, compose: string[], { run, fetch, patienceMs }: Omit<Tools, 'log'>): Promise<void> {
  const answers = await Promise.all(project.health.map(async path => ({ path, problem: await requestPath(url, path, fetch, patienceMs) })))
  // A service that stopped since it was healthy explains more than the path it left unanswered.
  await expectHealthy(project, compose, run)
  const failed = answers.filter(answer => answer.problem !== null)
  if (failed.length === 0) return
  const services = new Set(failed.map(({ path }) => serviceOf(project, path)).filter(name => name !== null))
  const outputs = await Promise.all([...services].map(name => lastOutput(name, compose, run)))
  throw new ShipError('project', [...failed.map(answer => answer.problem), ...outputs].join('\n'))
}

/** The service the gateway sends a path to: the one with the longest matching prefix. */
function serviceOf(project: Project, path: string): string | null {
  const matches = project.services.flatMap(({ name, public: prefixes }) => prefixes.filter(prefix => path.startsWith(prefix)).map(prefix => ({ name, prefix })))
  return matches.sort((a, b) => b.prefix.length - a.prefix.length)[0]?.name ?? null
}

/** Stops the project. `data` also removes its volumes and generated secrets, which belong together: a database keeps what was encrypted with them. */
export async function down(project: Project, { data }: { data: boolean }, { run }: Pick<Tools, 'run' | 'log'>): Promise<void> {
  const directory = await stateDirectory(project)
  if (await wasStarted(directory)) {
    const { status, stderr } = await run([...composeCommand(project, directory), 'down', '--remove-orphans', ...(data ? ['--volumes'] : [])], { show: 'stderr' })
    if (status !== 0) throw new ShipError('system', `Docker Compose could not stop the project:\n${stderr.trim()}`)
  }
  if (data) await rm(directory, { recursive: true, force: true })
}

export async function logs(project: Project, options: { service: string | null; follow: boolean; show: boolean }, run: Run): Promise<string> {
  const { service, follow, show } = options
  if (service && !project.services.some(({ name }) => name === service)) throw new ShipError('usage', `There is no service ${service} in ship.yaml`)
  const directory = await stateDirectory(project)
  if (!(await wasStarted(directory))) throw new ShipError('usage', `${project.name} was not started; run \`ship up\` first`)
  const command = [...composeCommand(project, directory), 'logs', '--no-color', ...(follow ? ['--follow'] : []), ...(service ? [service] : [])]
  const { status, stdout, stderr } = await run(command, show ? { show: 'stdout' } : {})
  if (status !== 0) throw new ShipError('system', `Docker Compose could not read the logs:\n${stderr.trim()}`)
  return stdout
}

/** Writes the bake file and returns its path. */
export async function writeBakeFile(project: Project, options: ImageOptions & { cache: 'gha' | null }): Promise<string> {
  const file = join(await stateDirectory(project), 'bake.json')
  await writeFile(file, JSON.stringify(bakeFile(project, options), null, 2))
  return file
}

async function build(project: Project, file: string, run: Run, log: Tools['log']): Promise<void> {
  log('Building the images')
  const built = await run(['docker', 'buildx', 'bake', '--file', file, '--load'], { cwd: project.directory, show: 'stderr' })
  if (built.status === 0) return
  const docker = await run(['docker', 'info'])
  if (docker.status !== 0) throw new ShipError('system', `Docker does not answer:\n${docker.stderr.trim()}`)
  throw new ShipError('project', 'The images do not build; the reason is above')
}

/** Asks until the path answers 2xx; what is wrong with it, or `null`. */
async function requestPath(url: string, path: string, fetch: Tools['fetch'], patienceMs: number): Promise<string | null> {
  const deadline = Date.now() + patienceMs
  while (true) {
    const problem = await requestOnce(url + path, path, fetch)
    if (problem === null || Date.now() >= deadline) return problem
    await Bun.sleep(pauseMs)
  }
}

async function requestOnce(url: string, path: string, fetch: Tools['fetch']): Promise<string | null> {
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(requestTimeoutMs) })
    await response.body?.cancel()
    return response.ok ? null : `${path} answered ${response.status}`
  } catch (error) {
    return `${path} did not answer: ${(error as Error).message}`
  }
}
