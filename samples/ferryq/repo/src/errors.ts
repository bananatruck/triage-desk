/**
 * Throw this from a processor to fail the job at once, without further attempts.
 * Added in 0.4.0.
 */
export class UnrecoverableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnrecoverableError'
  }
}

export class QueueClosedError extends Error {
  constructor() {
    super('queue is closed')
    this.name = 'QueueClosedError'
  }
}
