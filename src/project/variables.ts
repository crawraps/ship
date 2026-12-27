import { ShipError } from '../errors'
import { type Environment, type Project, referencePattern, type Service } from './schema'

export interface Values {
  url: string
  environment: Environment
  release: string
  postgresUrl: string | null
  serviceUrl: (service: Service) => string
  secrets: Record<string, string>
}

/** What one service gets: the project's variables, its own, then the environment's overrides in the same order. */
export function serviceVariables(project: Project, service: Service, values: Values): Record<string, string> {
  const overrides = project.overrides[values.environment]
  const variables = { ...project.env, ...service.env, ...overrides.env, ...overrides.services[service.name] }
  const known = knownValues(project, values)
  return Object.fromEntries(Object.entries(variables).map(([name, value]) => [name, value.replaceAll(referencePattern, (_, reference: string) => lookUp(known, reference))]))
}

function knownValues(project: Project, values: Values): Map<string, string> {
  const known = new Map([
    ['url', values.url],
    ['environment', values.environment],
    ['release', values.release],
  ])
  if (values.postgresUrl !== null) known.set('postgres.url', values.postgresUrl)
  for (const service of project.services) known.set(`services.${service.name}.url`, values.serviceUrl(service))
  for (const [name, value] of Object.entries(values.secrets)) known.set(`secrets.${name}`, value)
  return known
}

/** `loadProject` has checked every name, so only a secret without a value can be missing here. */
function lookUp(known: Map<string, string>, reference: string): string {
  const value = known.get(reference)
  if (value === undefined) throw new ShipError('usage', `${reference} has no value`)
  return value
}
