import { ShipError } from './errors'

export interface RunOptions {
  cwd?: string
  /** Added to this process's own. */
  env?: Record<string, string>
  /** Also pass both outputs on to this one of ours while it runs. */
  show?: 'stdout' | 'stderr'
}
export interface RunResult {
  status: number
  stdout: string
  stderr: string
}
export type Run = (command: string[], options?: RunOptions) => Promise<RunResult>

/** A missing program is a `system` error that names it. */
export const run: Run = async (command, { cwd, env, show } = {}) => {
  const [program = ''] = command
  if (!Bun.which(program)) throw new ShipError('system', `${program} is not installed`)
  const child = Bun.spawn(command, { cwd, env: { ...process.env, ...env }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, status] = await Promise.all([read(child.stdout, show), read(child.stderr, show), child.exited])
  return { status, stdout, stderr }
}

async function read(stream: ReadableStream<Uint8Array>, show: RunOptions['show']): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of stream) {
    if (show) process[show].write(chunk)
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}
