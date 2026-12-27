import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ShipError } from '../errors'
import type { Project } from '../project/schema'
import type { Run } from '../run'

interface Container {
  ID: string
  Service: string
  State: string
  Health: string
  ExitCode: number
}

/** The start of every Compose command for a project; `directory` is its state directory. */
export function composeCommand(project: Project, directory: string): string[] {
  return ['docker', 'compose', '--project-name', `ship-${project.name}`, '--file', join(directory, 'compose.json')]
}

export async function wasStarted(directory: string): Promise<boolean> {
  return readFile(join(directory, 'compose.json')).then(
    () => true,
    () => false,
  )
}

/** What is wrong with the containers, or `null` when all of them are healthy. */
export async function findFailure(project: Project, compose: string[], run: Run): Promise<ShipError | null> {
  const { stdout } = await run([...compose, 'ps', '--all', '--format', 'json'])
  const containers = stdout
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Container)
  const ours = containers.filter(container => project.services.some(service => service.name === container.Service))
  const others = containers.filter(container => !ours.includes(container))

  const broken = others.find(hasFailed)
  if (broken) return new ShipError('system', `${describe(broken)}\n${await lastOutput(broken, compose, run)}`)
  // A container that was only created waits for one that failed, so it is never to blame. One that still starts is, unless something of ours stopped the start.
  const failed = ours.find(hasFailed)
  if (failed) return projectFailure(project, failed, compose, run)
  if (others.some(container => !isHealthy(container))) return null
  const late = ours.find(container => container.State === 'running' && !isHealthy(container))
  return late ? projectFailure(project, late, compose, run) : null
}

function isHealthy(container: Container): boolean {
  return container.State === 'running' && container.Health === 'healthy'
}

function hasFailed({ State, Health }: Container): boolean {
  return State === 'exited' || State === 'dead' || Health === 'unhealthy'
}

function describe({ Service, State, ExitCode }: Container): string {
  return State === 'running' ? `${Service} is running but not healthy` : `${Service} exited with code ${ExitCode}`
}

async function projectFailure(project: Project, container: Container, compose: string[], run: Run): Promise<ShipError> {
  const parts = [describe(container)]
  if (container.State === 'running') {
    const { stdout } = await run(['docker', 'inspect', '--format', '{{range .State.Health.Log}}{{.Output}}{{"\\n"}}{{end}}', container.ID])
    const said = stdout.trim().split('\n').at(-1)
    parts.push(`Its health command: ${project.services.find(service => service.name === container.Service)?.health}`)
    if (said) parts.push(`It said: ${said}`)
  }
  return new ShipError('project', [...parts, await lastOutput(container, compose, run)].join('\n'))
}

async function lastOutput(container: Container, compose: string[], run: Run): Promise<string> {
  const { stdout, stderr } = await run([...compose, 'logs', '--no-color', '--tail', '50', container.Service])
  return `Its last output:\n${(stdout + stderr).trim() || '(none)'}`
}
