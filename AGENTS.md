# Rules

- This is a public repository that ships private projects. It holds no name, address or secret of any of them; the example uses `example.com`.
- Write the failing test first, then the code. What needs Docker is tested in `test/docker` and runs in CI.
- Never publish, tag, push or create anything on GitHub without being asked.
- `ship.yaml`'s keys, the commands and the exit codes are public. A change that breaks a project's file needs a new major version of the workflow.
- Every command runs without a screen: no prompts, and with `--json` one JSON object on stdout and everything else on stderr.
- A secret never reaches a log, an error message or a file inside a project.

`bun run check` runs the linter, the typecheck and the tests.
