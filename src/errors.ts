/** Whose failure it is: the project's own, a wrong `ship.yaml` or option, or everything around it. */
export type Failure = 'project' | 'usage' | 'system'

export class ShipError extends Error {
  constructor(
    readonly failure: Failure,
    message: string,
  ) {
    super(message)
    this.name = 'ShipError'
  }
}
