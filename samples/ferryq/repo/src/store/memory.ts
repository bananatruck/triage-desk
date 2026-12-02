import type { Job } from '../queue.js'

/** Keeps jobs in a Map. Everything is lost when the process exits. */
export class MemoryStore<T> {
  private readonly jobs = new Map<string, Job<T>>()

  save(job: Job<T>): void {
    this.jobs.set(job.id, job)
  }

  get(id: string): Job<T> | undefined {
    return this.jobs.get(id)
  }

  remove(id: string): boolean {
    return this.jobs.delete(id)
  }

  get size(): number {
    return this.jobs.size
  }
}
