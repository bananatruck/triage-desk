import type { Clock } from '../src/core/model.ts'
import type { Issue, Snapshot } from '../src/core/types.ts'

export function fakeClock(start = 1_000_000): Clock & { sleeps: number[]; time: () => number } {
  let now = start
  const sleeps: number[] = []
  return {
    now: () => now,
    time: () => now - start,
    sleeps,
    sleep: async (ms, signal) => {
      if (signal?.aborted) throw new Error('aborted')
      sleeps.push(ms)
      now += ms
    },
  }
}

export function tinySnapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    name: 'tiny',
    description: 'a tiny test repository',
    synthetic: true,
    files: [
      { path: 'src/a.ts', text: 'export const LIMIT = 30_000\nexport function go(delayMs: number) {\n  return setTimeout(run, delayMs)\n}\n' },
      { path: 'README.md', text: '# tiny\n\nRuns things later.\n' },
    ],
    issues: [
      { number: 1, title: 'Timer fires early', state: 'open', labels: ['bug'], body: 'A long delay of 40 days fires at once.' },
      { number: 2, title: 'Add colours', state: 'closed', labels: ['feature'], body: 'Please add colours to the output.' },
    ],
    labels: [
      { name: 'bug', description: '' },
      { name: 'feature', description: '' },
    ],
    ...over,
  }
}

export const NEW_ISSUE: Issue = { number: 9, title: 'Delay ignored', state: 'open', labels: [], body: 'My 30 day delay runs at once on version 1.2.0.' }
