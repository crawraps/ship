# ship

Checks, builds and starts a project described by one `ship.yaml`, on a developer's machine and in GitHub Actions. A version that does not start fails before it goes anywhere.

```
bunx github:crawraps/ship up
```

It needs [Bun](https://bun.sh), and Docker with Buildx and Compose for everything but `check`.

## `ship.yaml`

It stands in the project's root. [`example/ship.yaml`](example/ship.yaml) is a complete one.

| Key | Meaning |
| --- | --- |
| `name` | The project's name: lower case letters, digits and dashes |
| `kind` | `service` |
| `domain` | Where the project is served, without `https://` |
| `check` | The command that runs the project's checks |
| `apt` | Ubuntu packages the checks need |
| `postgres` | The major version of the project's database, if it has one |
| `services` | What runs, in the order it is started; see below |
| `health` | Paths that must answer 2xx once everything runs; a redirect is not enough |
| `env` | Variables of every service |
| `test`, `prod` | What differs in one environment: `domain`, `env`, and `services.<name>.env` |
| `secrets` | Each has either `generate`, which is `random` or a command that prints the secret, or `sample`, a stand-in for one that a person provides |

Each service:

| Key | Meaning |
| --- | --- |
| `port` | The port it listens on |
| `health` | A command run inside the container that succeeds when the service works. Letters, digits and `- _ . / : = @ , +` only; put anything longer in a file of the image |
| `public` | The path prefixes it answers, passed on unchanged. The longest one wins. A service without any is private |
| `dockerfile`, `target` | How its image is built: `Dockerfile` and its last stage by default. The build context is the project's root |
| `storage` | Names of storages and where they are mounted. Two services that use the same name share it |
| `env` | Its variables |
| `overlap` | `false` when two copies must never run together |
| `fingerprint` | A command that prints a value that changes when the service does |

`overlap` and `fingerprint` matter to deploys, which ship does not do yet.

A variable's value is text, so numbers and booleans are quoted. It may contain:

| Name | Value |
| --- | --- |
| `${url}` | The project's public address |
| `${environment}` | `test` or `prod` |
| `${release}` | The commit |
| `${postgres.url}` | The database |
| `${services.<name>.url}` | A service's private address |
| `${secrets.<name>}` | A secret |

Of two variables with one name the later wins: `env`, the service's `env`, the environment's `env`, the environment's `env` for that service.

A command under `generate` runs in the project's root with Bun, before any dependency is installed.

## Commands

| Command | Does |
| --- | --- |
| `ship check` | Runs the project's checks. `--install` first installs the `apt` packages and the dependencies from `bun.lock` or `package-lock.json` |
| `ship up` | Builds the images, starts the whole project as its `test` environment and waits until it is healthy. `--no-build` uses images that are there, `--port` changes the port from 8080 |
| `ship logs [service]` | Prints what the containers wrote; `--follow` keeps printing |
| `ship down` | Stops the project. `--data` also removes its data and generated secrets |
| `ship bake` | Writes a Docker bake file for the images and prints its path. `--tag`, `--registry` and `--cache gha` change what it builds |

All take `--directory` and `--json`, which prints one JSON object on stdout and everything else on stderr. Generated secrets and files are kept in `~/.local/state/ship/<name>`, not in the project.

| Exit code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | The project failed: its checks, its build, or a service that does not run |
| 2 | `ship.yaml` or an option is wrong |
| 3 | Something around the project failed, such as Docker or the network |

## GitHub Actions

`.github/workflows/ship.yaml` in the project:

```yaml
name: Ship
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
  packages: write
jobs:
  ship:
    uses: crawraps/ship/.github/workflows/ship.yaml@v1
    secrets: inherit
```

It runs the checks, builds the images and starts the project from them. On a push to the default branch it then puts those same images into the GitHub Container Registry, tagged with the commit. The checks use the Bun version from `packageManager` and the Node version from `engines` in `package.json`.
