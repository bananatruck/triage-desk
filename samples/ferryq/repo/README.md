# ferryq

A small in-process job queue for Node.js with retries, backoff and delayed jobs.

This repository is synthetic: it was written as sample data for Triage Desk and is not a published package.

## Install

    npm install ferryq

## Use

```ts
import { Queue } from 'ferryq'

const queue = new Queue({ concurrency: 2, maxAttempts: 5 })
queue.process(async (job) => sendEmail(job.data))
await queue.add({ to: 'a@example.com' }, { delayMs: 60_000 })
```

See `docs/configuration.md` for every option.
