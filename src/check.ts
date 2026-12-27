import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { ShipError } from './errors'
import type { Tools } from './local/up'
import type { Project } from './project/schema'

/** Runs the project's own checks; `install` first gets what they need, on a machine that has nothing yet. */
export async function check(project: Project, { install }: { install: boolean }, { run, log }: Pick<Tools, 'run' | 'log'>): Promise<void> {
  const step = async (command: string[], failure: 'project' | 'system', shown = command.join(' ')) => {
    log(shown)
    const { status } = await run(command, { cwd: project.directory, show: 'stderr' })
    if (status !== 0) throw new ShipError(failure, `\`${shown}\` failed with code ${status}`)
  }

  if (install) {
    if (project.apt.length > 0) {
      await step(['sudo', 'apt-get', 'update'], 'system')
      await step(['sudo', 'apt-get', 'install', '-y', '--no-install-recommends', ...project.apt], 'system')
    }
    const command = await installCommand(project.directory)
    if (command) await step(command, 'project')
  }
  if (project.check) await step(['sh', '-c', project.check], 'project', project.check)
  else log('ship.yaml has no check')
}

async function installCommand(directory: string): Promise<string[] | null> {
  const has = (file: string) =>
    access(join(directory, file)).then(
      () => true,
      () => false,
    )
  if (!(await has('package.json'))) return null
  if (await has('bun.lock')) return ['bun', 'install', '--frozen-lockfile']
  if (await has('package-lock.json')) return ['npm', 'ci']
  throw new ShipError('project', 'package.json has no lockfile beside it; commit bun.lock or package-lock.json')
}
