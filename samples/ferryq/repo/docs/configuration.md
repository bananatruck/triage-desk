# Configuration

## Queue options

| Option | Default | Meaning |
|---|---|---|
| `concurrency` | 1 | How many jobs run at the same time. |
| `maxAttempts` | 3 | Attempts per job, including the first. |
| `backoff.baseDelay` | 1000 | Delay before the first retry, in milliseconds. |
| `backoff.maxDelay` | 30000 | Upper bound for any single retry delay, in milliseconds. |
| `backoff.jitter` | false | Spread retries at random between 0 and the computed delay. |
| `removeOnComplete` | true | Drop finished jobs from the store. |

## Job options

| Option | Default | Meaning |
|---|---|---|
| `delayMs` | none | Wait this long before the first attempt, in milliseconds. |

## Failing a job without retries

Throw `UnrecoverableError` from your processor. The job moves to `failed` at once, whatever `maxAttempts` is.

```ts
import { UnrecoverableError } from 'ferryq'

queue.process(async (job) => {
  if (!job.data.to) throw new UnrecoverableError('no recipient')
  await sendEmail(job.data)
})
```
