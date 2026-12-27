import type { Project, Service } from '../project/schema'

export interface ImageOptions {
  tag: string
  /** Such as `ghcr.io/owner`; `null` for images that stay on this machine. */
  registry: string | null
}

export interface BakeTarget {
  context: string
  dockerfile: string
  target?: string
  tags: string[]
  'cache-from'?: string[]
  'cache-to'?: string[]
}

export interface BakeFile {
  group: { default: { targets: string[] } }
  target: Record<string, BakeTarget>
}

/** `[<registry>/]<project>-<service>:<tag>`; registries accept lower case only. */
export function imageName(project: Project, service: Service, { registry, tag }: ImageOptions): string {
  const name = `${project.name}-${service.name}:${tag}`
  return registry ? `${registry.toLowerCase()}/${name}` : name
}

/** What `docker buildx bake` builds: every service at once, so that shared stages are built once. */
export function bakeFile(project: Project, options: ImageOptions & { cache: 'gha' | null }): BakeFile {
  return {
    group: { default: { targets: project.services.map(service => service.name) } },
    target: Object.fromEntries(project.services.map(service => [service.name, bakeTarget(project, service, options)])),
  }
}

function bakeTarget(project: Project, service: Service, options: ImageOptions & { cache: 'gha' | null }): BakeTarget {
  const scope = `scope=${project.name}-${service.name}`
  return {
    context: project.directory,
    dockerfile: service.dockerfile,
    ...(service.target && { target: service.target }),
    tags: [imageName(project, service, options)],
    ...(options.cache && { 'cache-from': [`type=gha,${scope}`], 'cache-to': [`type=gha,mode=max,${scope}`] }),
  }
}
