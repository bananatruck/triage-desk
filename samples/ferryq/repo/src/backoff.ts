export interface BackoffOptions {
  /** Delay before the second attempt, in milliseconds. */
  baseDelay: number
  /** Upper bound for any single delay, in milliseconds. */
  maxDelay: number
  /** Spread retries out at random between 0 and the computed delay. */
  jitter: boolean
}

export const DEFAULT_BACKOFF: BackoffOptions = {
  baseDelay: 1_000,
  maxDelay: 30_000,
  jitter: false,
}

/**
 * Delay before attempt number `attempt` (2 for the first retry).
 * Doubles each attempt: baseDelay, 2 * baseDelay, 4 * baseDelay, ...
 */
export function computeDelay(attempt: number, opts: BackoffOptions = DEFAULT_BACKOFF): number {
  const exponential = opts.baseDelay * 2 ** (attempt - 2)
  if (opts.jitter) {
    return Math.round(Math.random() * exponential)
  }
  return Math.min(exponential, opts.maxDelay)
}
