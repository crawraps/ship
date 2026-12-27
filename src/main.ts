#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// Bun would otherwise load the bunfig.toml and .env of the project ship runs in, into ship and every command it starts.
import { parseArgs } from 'node:util'
import { check } from './check'
import { type Failure, ShipError } from './errors'
import { down, logs, type Tools, up, writeBakeFile } from './local/up'
import { loadProject } from './project/load'
import type { Project } from './project/schema'
import { run } from './run'

const help = `ship checks, builds and starts the project described by ship.yaml.

  ship check [--install]        Run the project's checks; --install first installs its apt packages and dependencies
  ship bake                     Write a Docker bake file for the images and print its path
       [--tag <tag>] [--registry <registry>] [--cache gha]
  ship up                       Build the images, start the whole project and wait until it is healthy
       [--tag <tag>] [--registry <registry>] [--no-build] [--port <port>]
  ship logs [service]           Print what the containers wrote; --follow keeps printing
  ship down [--data]            Stop the project; --data also removes its data and generated secrets

Every command takes --directory <path> (default: the current one), --json and --help.
Exit codes: 1 the project failed, 2 ship.yaml or an option is wrong, 3 something around the project failed.`

const exitCodes: Record<Failure, number> = { project: 1, usage: 2, system: 3 }

const options = {
  directory: { type: 'string', default: '.' },
  json: { type: 'boolean', default: false },
  help: { type: 'boolean', default: false },
  install: { type: 'boolean', default: false },
  tag: { type: 'string', default: 'local' },
  registry: { type: 'string' },
  cache: { type: 'string' },
  'no-build': { type: 'boolean', default: false },
  port: { type: 'string', default: '8080' },
  follow: { type: 'boolean', default: false },
  data: { type: 'boolean', default: false },
} as const

type OptionName = keyof typeof options
type Values = ReturnType<typeof parse>['values']

interface Command {
  options: OptionName[]
  /** How many arguments it takes at most. */
  arguments: number
  /** `result` is what `--json` adds, `text` what a person reads on stdout. */
  start: (project: Project, values: Values, args: string[]) => Promise<{ result?: object; text?: string }>
}

const tools: Tools = {
  run,
  fetch: (url, init) => fetch(url, init),
  log: line => console.error(line),
  patienceMs: 30_000,
}

const commands: Record<string, Command> = {
  check: {
    options: ['install'],
    arguments: 0,
    start: async (project, { install }) => {
      await check(project, { install }, tools)
      return {}
    },
  },
  bake: {
    options: ['tag', 'registry', 'cache'],
    arguments: 0,
    start: async (project, { tag, registry = null, cache = null }) => {
      if (cache !== null && cache !== 'gha') throw new ShipError('usage', `--cache takes gha, not ${cache}`)
      const file = await writeBakeFile(project, { tag, registry, cache })
      return { result: { file }, text: file }
    },
  },
  up: {
    options: ['tag', 'registry', 'no-build', 'port'],
    arguments: 0,
    start: async (project, { tag, registry = null, 'no-build': noBuild, port }) => {
      const result = await up(project, { tag, registry, build: !noBuild, port: toPort(port), release: process.env.GITHUB_SHA || 'local' }, tools)
      return { result, text: `${project.name} runs at ${result.url}` }
    },
  },
  logs: {
    options: ['follow'],
    arguments: 1,
    start: async (project, { follow, json }, [service = null]) => {
      if (follow && json) throw new ShipError('usage', '--follow never ends, so it does not go with --json')
      const text = await logs(project, { service, follow, show: !json }, run)
      return { result: { logs: text } }
    },
  },
  down: {
    options: ['data'],
    arguments: 0,
    start: async (project, { data }) => {
      await down(project, { data }, tools)
      return {}
    },
  },
}

function parse(args: string[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true, tokens: true })
  } catch (error) {
    throw new ShipError('usage', (error as Error).message)
  }
}

function toPort(text: string): number {
  const port = Number(text)
  if (!/^\d+$/.test(text) || port < 1 || port > 65535) throw new ShipError('usage', `--port takes a number from 1 to 65535, not ${text}`)
  return port
}

async function start(args: string[]): Promise<{ result?: object; text?: string }> {
  const { values, positionals, tokens } = parse(args)
  const [name, ...rest] = positionals
  if (values.help || (!name && args.length === 0)) return { text: help }
  const command = name && Object.hasOwn(commands, name) ? commands[name] : undefined
  if (!command) throw new ShipError('usage', `${name ? `There is no command ${name}` : 'No command given'}\n\n${help}`)
  for (const token of tokens) {
    if (token.kind === 'option' && ![...command.options, 'directory', 'json'].includes(token.name)) throw new ShipError('usage', `ship ${name} does not take ${token.rawName}`)
  }
  if (rest.length > command.arguments) throw new ShipError('usage', `ship ${name} does not take ${rest[command.arguments]}`)
  return command.start(await loadProject(values.directory), values, rest)
}

/** GitHub shows an `::error::` line on the run's page; line breaks in it are written like in a URL. */
function escapeAnnotation(text: string): string {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

async function main(args: string[]): Promise<number> {
  const json = args.includes('--json')
  try {
    const { result, text } = await start(args)
    if (json) console.log(JSON.stringify({ ok: true, ...result }))
    else if (text) console.log(text)
    return 0
  } catch (error) {
    const failure = error instanceof ShipError ? error.failure : 'system'
    const message = (error as Error).message
    if (json) console.log(JSON.stringify({ ok: false, failure, message }))
    else console.error(`\n${message}`)
    if (process.env.GITHUB_ACTIONS === 'true') console.error(`::error title=ship ${args[0] ?? ''}::${escapeAnnotation(message)}`)
    return exitCodes[failure]
  }
}

process.exitCode = await main(process.argv.slice(2))
