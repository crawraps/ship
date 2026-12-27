import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parse, YAMLParseError } from 'yaml'
import type { z } from 'zod'
import { ShipError } from '../errors'
import { type Overrides, type Project, projectSchema, referencePattern } from './schema'

/** Names `ship up` and Docker's bake file use themselves. */
const reservedNames = ['postgres', 'gateway', 'default']

/** Reads `<directory>/ship.yaml`; throws one `usage` error that lists every problem. */
export async function loadProject(directory: string): Promise<Project> {
  const root = resolve(directory)
  const parsed = projectSchema.safeParse(parseYaml(await readProjectFile(root)))
  if (!parsed.success) throw invalid(parsed.error.issues.flatMap(describeIssue))

  const { test, prod, services, ...rest } = parsed.data
  const project: Project = {
    ...rest,
    directory: root,
    services: Object.entries(services).map(([name, service]) => ({ name, ...service })),
    overrides: { test: toOverrides(test), prod: toOverrides(prod) },
  }
  const problems = [...findNameProblems(project), ...findReferenceProblems(project)]
  if (problems.length > 0) throw invalid(problems)
  return project
}

async function readProjectFile(root: string): Promise<string> {
  try {
    return await readFile(join(root, 'ship.yaml'), 'utf8')
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new ShipError('usage', `No ship.yaml in ${root}`)
    throw error
  }
}

function parseYaml(text: string): unknown {
  try {
    return parse(text)
  } catch (error) {
    if (error instanceof YAMLParseError) throw invalid([error.message])
    throw error
  }
}

function invalid(problems: string[]): ShipError {
  return new ShipError('usage', ['ship.yaml is not valid:', ...problems.map(problem => `  ${problem}`)].join('\n'))
}

function describeIssue(issue: z.core.$ZodIssue): string[] {
  const at = issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''
  if (issue.code === 'invalid_key') return issue.issues.map(inner => `${at}the name ${inner.message}`)
  return [`${at}${issue.message}`]
}

function toOverrides(parsed: z.output<typeof projectSchema>['test']): Overrides {
  return { ...parsed, services: Object.fromEntries(Object.entries(parsed.services).map(([name, { env }]) => [name, env])) }
}

function findNameProblems(project: Project): string[] {
  const problems: string[] = []
  const prefixes = new Map<string, string>()
  for (const { name, public: paths } of project.services) {
    if (reservedNames.includes(name)) problems.push(`services.${name}: this name is reserved`)
    for (const path of paths) {
      const other = prefixes.get(path)
      if (other) problems.push(`services.${name}.public: ${path} already belongs to ${other}`)
      prefixes.set(path, name)
    }
  }
  for (const environment of ['test', 'prod'] as const) {
    for (const name of Object.keys(project.overrides[environment].services)) {
      if (!project.services.some(service => service.name === name)) problems.push(`${environment}.services.${name}: there is no such service`)
    }
  }
  return problems
}

function findReferenceProblems(project: Project): string[] {
  const known = new Set(['url', 'environment', 'release'])
  for (const service of project.services) known.add(`services.${service.name}.url`)
  for (const secret of Object.keys(project.secrets)) known.add(`secrets.${secret}`)
  if (project.postgres !== null) known.add('postgres.url')

  return [...allVariables(project)].flatMap(([path, value]) => {
    const problems = [...value.matchAll(referencePattern)]
      .filter(([, name]) => !known.has(name ?? ''))
      .map(([text, name]) => (name === 'postgres.url' ? `${path}: ${text} needs a postgres version in ship.yaml` : `${path}: ${text} is not known`))
    if (value.replaceAll(referencePattern, '').includes('${')) problems.push(`${path}: a \${ is not closed`)
    return problems
  })
}

function* allVariables(project: Project): Generator<[path: string, value: string]> {
  const sets: Array<[string, Record<string, string>]> = [
    ['env', project.env],
    ...project.services.map(({ name, env }): [string, Record<string, string>] => [`services.${name}.env`, env]),
  ]
  for (const environment of ['test', 'prod'] as const) {
    const { env, services } = project.overrides[environment]
    sets.push([`${environment}.env`, env])
    for (const [name, serviceEnv] of Object.entries(services)) sets.push([`${environment}.services.${name}.env`, serviceEnv])
  }
  for (const [path, env] of sets) for (const [name, value] of Object.entries(env)) yield [`${path}.${name}`, value]
}
