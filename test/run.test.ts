import { expect, test } from 'bun:test'
import { run } from '../src/run'
import { failureOf, temporaryDirectory } from './helpers'

test('returns the status and both outputs', async () => {
  expect(await run(['sh', '-c', 'echo out; echo "$A" >&2; exit 4'], { env: { A: 'err' } })).toEqual({ status: 4, stdout: 'out\n', stderr: 'err\n' })
})

test('runs in the given directory', async () => {
  const cwd = await temporaryDirectory()
  expect((await run(['pwd'], { cwd })).stdout).toBe(`${cwd}\n`)
})

test('names a program that is not installed', async () => {
  const error = await failureOf(run(['no-such-program', 'x']))
  expect(error.failure).toBe('system')
  expect(error.message).toContain('no-such-program')
})
