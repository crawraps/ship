import { z } from 'zod'

export type Environment = 'test' | 'prod'
/** Made once per environment, by a command or at random, or typed in; `sample` stands in for it on a developer's machine and in CI. */
export type SecretSource = { generate: string } | { sample: string }

export interface Service {
  name: string
  /** Relative to the project's directory. */
  dockerfile: string
  target: string | null
  port: number
  public: string[]
  health: string
  fingerprint: string | null
  overlap: boolean
  /** Storage name to the path it is mounted at. */
  storage: Record<string, string>
  env: Record<string, string>
}

export interface Overrides {
  domain: string | null
  env: Record<string, string>
  services: Record<string, Record<string, string>>
}

export interface Project {
  name: string
  kind: 'service'
  directory: string
  domain: string
  check: string | null
  apt: string[]
  postgres: number | null
  /** In the order they are deployed. */
  services: Service[]
  health: string[]
  env: Record<string, string>
  overrides: Record<Environment, Overrides>
  secrets: Record<string, SecretSource>
}

const name = z.string().regex(/^[a-z][a-z0-9-]*$/, 'must be lower case letters, digits and dashes, starting with a letter')
const variableName = z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be upper case letters, digits and underscores')
const variables = z.record(variableName, z.string({ error: 'must be text; quote it' })).default({})
const command = z.string().trim().min(1, 'must not be empty')
const domain = z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'must be a domain without https:// or a path')

const service = z.strictObject({
  dockerfile: z.string().min(1).default('Dockerfile'),
  target: z.string().min(1).nullable().default(null),
  port: z.int().min(1).max(65535),
  public: z.array(z.string().regex(/^\/[A-Za-z0-9._~/-]*$/, 'must start with / and be a plain path')).default([]),
  health: command.regex(/^[a-zA-Z0-9 \-_./:=@,+]+$/, 'must be a plain command without quotes, brackets, pipes or variables; put anything longer in a file of the image'),
  fingerprint: command.nullable().default(null),
  overlap: z.boolean().default(true),
  storage: z.record(name, z.string().regex(/^\/[^:]+$/, 'must be an absolute path')).default({}),
  env: variables,
})

const overrides = z
  .strictObject({
    domain: domain.nullable().default(null),
    env: variables,
    services: z.record(name, z.strictObject({ env: variables })).default({}),
  })
  .prefault({})

export const projectSchema = z.strictObject({
  name,
  kind: z.literal('service'),
  domain,
  check: command.nullable().default(null),
  apt: z.array(z.string().regex(/^[a-z0-9][a-z0-9+.-]*$/, 'must be a package name')).default([]),
  postgres: z.int().min(13).nullable().default(null),
  services: z.record(name, service).refine(services => Object.keys(services).length > 0, 'must have at least one service'),
  health: z.array(z.string().startsWith('/', 'must start with /')).min(1, 'must have at least one path'),
  env: variables,
  test: overrides,
  prod: overrides,
  secrets: z
    .record(
      variableName,
      z.union([z.strictObject({ generate: command }), z.strictObject({ sample: z.string({ error: 'must be text; quote it' }) })], {
        error: 'must have either generate or sample, as text',
      }),
    )
    .default({}),
})

/** A `${name}` in a variable's value. */
export const referencePattern: RegExp = /\$\{([^}]*)\}/g
