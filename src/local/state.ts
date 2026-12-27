import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ShipError } from '../errors'
import type { Project } from '../project/schema'
import type { Run } from '../run'

/** Where ship keeps what it generates for a project: outside the project, so none has to ignore it in git, Docker or a linter. */
export async function stateDirectory(project: Project): Promise<string> {
  const directory = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'ship', project.name)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  return directory
}

/** Every secret of the project: samples from ship.yaml, generated ones made once and kept in `secrets.json`. */
export async function localSecrets(project: Project, run: Run): Promise<Record<string, string>> {
  const file = join(await stateDirectory(project), 'secrets.json')
  const generated = await readGenerated(file)
  const secrets: Record<string, string> = {}
  for (const [name, source] of Object.entries(project.secrets)) {
    if ('sample' in source) {
      secrets[name] = source.sample
      continue
    }
    generated[name] ??= source.generate === 'random' ? randomSecret() : await generateSecret(project, name, source.generate, run)
    secrets[name] = generated[name]
  }
  await writeFile(file, JSON.stringify(generated, null, 2), { mode: 0o600 })
  await chmod(file, 0o600)
  return secrets
}

async function readGenerated(file: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new ShipError('system', `Cannot read ${file}; \`ship down --data\` starts over`)
  }
}

function randomSecret(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
}

/** Its messages leave out what the command printed on stdout, which may be part of a key. */
async function generateSecret(project: Project, name: string, command: string, run: Run): Promise<string> {
  const { status, stdout, stderr } = await run(['sh', '-c', command], { cwd: project.directory })
  if (status !== 0) throw new ShipError('project', `The command that generates ${name} failed with code ${status}:\n${stderr.trim()}`)
  const value = stdout.trim()
  if (!value) throw new ShipError('project', `The command that generates ${name} printed nothing`)
  return value
}
