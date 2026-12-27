import { expect, test } from 'bun:test'
import { loadProject } from '../src/project/load'
import type { Environment, Project } from '../src/project/schema'
import { serviceVariables } from '../src/project/variables'
import { base, projectDirectory } from './helpers'

async function project(extra: string): Promise<Project> {
  return loadProject(await projectDirectory(`${base}${extra}`))
}

function variablesOf(loaded: Project, environment: Environment = 'test', secret = 's3cret'): Record<string, string> {
  return serviceVariables(loaded, loaded.services[0]!, {
    url: 'http://localhost:8080',
    environment,
    release: 'abc',
    postgresUrl: 'postgres://db',
    serviceUrl: service => `http://${service.name}:${service.port}`,
    secrets: { KEY: secret },
  })
}

test('fills in every name', async () => {
  const loaded = await project('\nenv: { A: "${url}/x-${environment}-${release}", B: "${services.api.url}/y" }')
  expect(variablesOf(loaded)).toEqual({
    A: 'http://localhost:8080/x-test-abc',
    B: 'http://api:3000/y',
    DATABASE_URL: 'postgres://db',
    KEY: 's3cret',
  })
})

const layers = `
env: { A: project, B: project, C: project, D: project }
test: { env: { C: test, D: test }, services: { api: { env: { D: test-api } } } }
prod: { env: { A: prod } }`

test('lets the more specific variable win', async () => {
  const loaded = await loadProject(await projectDirectory(`${base}${layers}`.replace('env: { DATABASE_URL', 'env: { B: service, C: service, D: service, DATABASE_URL')))
  expect(variablesOf(loaded)).toMatchObject({ A: 'project', B: 'service', C: 'test', D: 'test-api' })
  expect(variablesOf(loaded, 'prod')).toMatchObject({ A: 'prod', B: 'service', C: 'service', D: 'service' })
})

test('does not look for names in a value it filled in', async () => {
  expect(variablesOf(await project(''), 'test', '${url} $& $1').KEY).toBe('${url} $& $1')
})
