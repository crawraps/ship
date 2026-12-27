import { expect, test } from 'bun:test'
import { bakeFile, imageName } from '../src/local/images'
import { loadProject } from '../src/project/load'
import { base, projectDirectory } from './helpers'

const twoServices = base.replace('health: [/api/health]', '  web: { target: web, port: 8080, health: "true", dockerfile: web/Dockerfile }\nhealth: [/api/health]')

test('names an image after the project and the service', async () => {
  const project = await loadProject(await projectDirectory(base))
  const [api] = project.services
  expect(imageName(project, api!, { registry: null, tag: 'local' })).toBe('demo-api:local')
  expect(imageName(project, api!, { registry: 'ghcr.io/Owner', tag: 'abc' })).toBe('ghcr.io/owner/demo-api:abc')
})

test('builds every service from its stage', async () => {
  const project = await loadProject(await projectDirectory(twoServices))
  expect(bakeFile(project, { registry: null, tag: 'local', cache: null })).toEqual({
    group: { default: { targets: ['api', 'web'] } },
    target: {
      api: { context: project.directory, dockerfile: 'Dockerfile', tags: ['demo-api:local'] },
      web: { context: project.directory, dockerfile: 'web/Dockerfile', target: 'web', tags: ['demo-web:local'] },
    },
  })
})

test('gives each image its own place in the GitHub cache', async () => {
  const project = await loadProject(await projectDirectory(base))
  expect(bakeFile(project, { registry: null, tag: 'local', cache: 'gha' }).target.api).toMatchObject({
    'cache-from': ['type=gha,scope=demo-api'],
    'cache-to': ['type=gha,mode=max,scope=demo-api'],
  })
})
