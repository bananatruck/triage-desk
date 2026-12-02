import type { Job } from './queue.js'

type Release = (job: Job) => void

/**
 * Holds delayed jobs until they are due, then hands them back to the queue.
 */
export class Scheduler {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly release: Release) {}

  schedule(job: Job, delayMs: number): void {
    if (delayMs <= 0) {
      this.release(job)
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(job.id)
      this.release(job)
    }, delayMs)
    this.timers.set(job.id, timer)
  }

  cancel(jobId: string): boolean {
    const timer = this.timers.get(jobId)
    if (timer === undefined) return false
    clearTimeout(timer)
    this.timers.delete(jobId)
    return true
  }

  get pending(): number {
    return this.timers.size
  }

  close(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }
}
