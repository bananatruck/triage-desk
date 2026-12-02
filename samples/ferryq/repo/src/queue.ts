import { computeDelay, DEFAULT_BACKOFF, type BackoffOptions } from './backoff.js'
import { QueueClosedError, UnrecoverableError } from './errors.js'
import { Scheduler } from './scheduler.js'
import { MemoryStore } from './store/memory.js'

export interface QueueOptions {
  /** How many jobs run at the same time. Default 1. */
  concurrency?: number
  /** Attempts per job, including the first. Default 3. */
  maxAttempts?: number
  backoff?: Partial<BackoffOptions>
  /** Drop finished jobs from the store. Default true. */
  removeOnComplete?: boolean
}

export interface JobOptions {
  /** Wait this long before the first attempt, in milliseconds. */
  delayMs?: number
}

export interface Job<T = unknown> {
  id: string
  data: T
  attempts: number
  state: 'waiting' | 'delayed' | 'active' | 'completed' | 'failed'
  error?: string
}

type Processor<T> = (job: Job<T>) => Promise<void>

export class Queue<T = unknown> {
  private readonly store = new MemoryStore<T>()
  private readonly scheduler = new Scheduler((job) => this.enqueue(job as Job<T>))
  private readonly waiting: Job<T>[] = []
  private processor: Processor<T> | undefined
  private active = 0
  private closed = false
  private nextId = 1
  readonly concurrency: number
  readonly maxAttempts: number
  readonly backoff: BackoffOptions
  readonly removeOnComplete: boolean

  constructor(opts: QueueOptions = {}) {
    this.concurrency = opts.concurrency ?? 1
    this.maxAttempts = opts.maxAttempts ?? 3
    this.backoff = { ...DEFAULT_BACKOFF, ...opts.backoff }
    this.removeOnComplete = opts.removeOnComplete ?? true
  }

  async add(data: T, opts: JobOptions = {}): Promise<Job<T>> {
    if (this.closed) throw new QueueClosedError()
    const job: Job<T> = { id: String(this.nextId++), data, attempts: 0, state: 'waiting' }
    this.store.save(job)
    if (opts.delayMs !== undefined && opts.delayMs > 0) {
      job.state = 'delayed'
      this.scheduler.schedule(job, opts.delayMs)
    } else {
      this.enqueue(job)
    }
    return job
  }

  process(processor: Processor<T>): void {
    this.processor = processor
    this.drain()
  }

  close(): void {
    this.closed = true
    this.scheduler.close()
  }

  private enqueue(job: Job<T>): void {
    job.state = 'waiting'
    this.waiting.push(job)
    this.drain()
  }

  private drain(): void {
    while (this.processor && this.active < this.concurrency && this.waiting.length > 0) {
      const job = this.waiting.shift()!
      void this.run(job)
    }
  }

  private async run(job: Job<T>): Promise<void> {
    this.active++
    job.state = 'active'
    job.attempts++
    try {
      await this.processor!(job)
      job.state = 'completed'
      if (this.removeOnComplete) this.store.remove(job.id)
    } catch (err) {
      job.error = err instanceof Error ? err.message : String(err)
      if (err instanceof UnrecoverableError || job.attempts >= this.maxAttempts) {
        job.state = 'failed'
      } else {
        job.state = 'delayed'
        this.scheduler.schedule(job, computeDelay(job.attempts + 1, this.backoff))
      }
    } finally {
      this.active--
      this.drain()
    }
  }
}
