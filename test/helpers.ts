import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ShipError } from '../src/errors'

export const base = `
name: demo
kind: service
domain: demo.example.com
postgres: 17
services:
  api:
    port: 3000
    public: [/api]
    health: bun healthcheck.ts
    env: { DATABASE_URL: "\${postgres.url}", KEY: "\${secrets.KEY}" }
health: [/api/health]
secrets:
  KEY: { generate: random }
`

export function temporaryDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'ship-test-'))
}

export async function projectDirectory(yaml: string): Promise<string> {
  const directory = await temporaryDirectory()
  await writeFile(join(directory, 'ship.yaml'), yaml)
  return directory
}

/** The error a call ends with; fails the test when it succeeds or throws anything else. */
export async function failureOf(call: Promise<unknown>): Promise<ShipError> {
  try {
    await call
  } catch (error) {
    if (error instanceof ShipError) return error
    throw error
  }
  throw new Error('Expected a ShipError, but the call succeeded')
}
