# Triage Desk - Devpost text

Demo video: https://youtu.be/URWIu4F20_k

## Tagline

Issue triage that shows its work: every claim links to its evidence, and a checker drops claims the evidence does not support.

## Try it in one minute

Open https://bananatruck.github.io/triage-desk/ and press **Run triage** with "Scripted sample" and issue #41 selected.
Watch the trace fill in, then click any evidence button in the note (for example `src/scheduler.ts:13-21`) to see the cited lines with the quote highlighted.
The scripted sample needs no key and calls no model: its model replies were written by hand and are replayed through the real pipeline, and the app says so on every screen.
The repository it triages, `ferryq`, and all of its issues are synthetic, written for this project.
No live model run is shown anywhere in this submission, including the video and the screenshots.

## Inspiration

Maintainers of small open source projects get more issues than they can read carefully.
AI triage bots help with volume, but they write confident notes ("this is caused by X in file Y", "duplicate of #12") that a maintainer has to re-check by hand, which defeats the point.
We wanted a triage agent whose every statement can be checked in one click, and which throws away statements that do not check out before a human ever sees them.

## What it does

Given a new issue and a snapshot of the repository (its files, earlier issues and label set), Triage Desk runs a small pipeline of agent steps:

1. **Classify**: kind (bug, feature, question, docs), component, a one-sentence summary and search terms.
2. **Investigate**: the model calls four tools (`search_code`, `read_file`, `search_issues`, `get_issue`) and reports findings as claims, each with evidence: file lines plus a quote, or an earlier issue plus a quote.
3. **Check**: a deterministic checker rejects any claim whose quote is not at the cited place, or that mentions a code identifier, number, file path or issue number that its evidence does not contain.
   Rejections go back to the model with the exact reasons, once; claims still wrong are dropped and listed.
4. **Duplicates**: BM25 retrieval picks up to three earlier issues; the model judges each as duplicate, related or unrelated, with a claim quoting that issue, checked the same way.
5. **Draft**: labels from the repository's own label set, and a first reply that may cite only verified claims.
   A reply checker rejects any code name, number, line, file path or issue number in the reply that the claims it cites do not back; a reply that still fails after one revision is marked "Do not post as is".

The result is a triage note where every claim has a "checked" badge and opens its evidence: the cited lines with the quote highlighted, or the earlier issue.
The whole run is a trace (every model call, retry, rate-limit wait, schema rejection, tool call and result, checker verdict) that the app shows live, steps through, replays, and saves as JSON.
The same pipeline runs from the command line, and a `snapshot` command builds a snapshot of your own repository from a local checkout and `gh issue list` output, which the command line or the web app can then triage live with your own key.

## How we built it

- **TypeScript, no runtime dependencies.** A static web app (Vite, no framework) on GitHub Pages, and a command line that runs the TypeScript sources directly on Node 22.
- **One narrow model interface.** `ModelClient.complete()` has two implementations: an OpenAI-compatible chat completions client that uses the user's own key, and a scripted client that replays hand-written replies and refuses to run out of order, so a sample cannot drift from the pipeline unnoticed.
- **Typed step contracts.** A small runtime schema validator with static types checks every model reply and every tool argument.
  Invalid replies go back with path-precise errors (for example `result.kind: expected one of bug, feature, question, docs, other, got "defect"`), at most twice, then the run fails with a typed error the UI shows.
- **Failure handling.** HTTP 429 waits exactly the `Retry-After` time; 5xx, network errors and timeouts back off exponentially with jitter; a refused key is never retried.
  A client-side rate gate, a per-run model-call budget, a per-request timeout and cancellation bound every run.
  Tool errors (an unknown file, a range past the end) go back to the model as results it can act on.
- **Retrieval.** BM25 over overlapping 24-line windows of every file and over earlier issues, with identifiers split on camelCase and snake_case.
- **Prompt injection.** Issue text and tool results are fenced as data.
  A model steered by a hostile issue still cannot cite a quote, file, line, identifier, number or issue that is not there; it can still draw a wrong conclusion from a correct quote, which the checker does not catch.
- **Tests.** 135 Vitest tests in 14 files cover the validator, retrieval, every tool, every checker rule, retries with a fake clock, the rate gate, the step runner, all three scripted samples end to end, a live run against a fake endpoint (including a check that the key never appears in the trace or note), the note, saved runs, the command line and the static server used by the smoke test.
  A browser smoke test drives the production build in Chromium at 1440 and 390 pixels wide (40 checks, keyboard-only run, evidence dialog and focus return, the status announcement of a rejected claim, live mode against a fake endpoint, loading a snapshot).
  GitHub Actions runs lint, type-check, tests, build and the smoke test on every push.

AI coding agents built this project, directed by Kesh, who chose the idea and what ships.
Tools used: Claude (Opus 5.5 agents, with a Fable 5.2 planner).

## Challenges we ran into

- Making the checker strict enough to catch invented details without rejecting honest claims.
  It checks the quote location and the identifiers, numbers, paths and issue numbers a claim mentions; it deliberately does not judge reasoning, and the note says "checked", not "true".
- Keeping the scripted sample honest.
  Its replies are labelled as hand-written everywhere, faults it raises are labelled as scripted, and the tests pin every verdict so a change in the sample repository that breaks a citation fails CI.
- Feedback loops that end.
  Every turn of a step either finishes, spends a tool call or spends an invalid reply, so every run terminates within a stated budget.

## Accomplishments that we're proud of

- The demo shows a model's invented claim (a `MAX_DELAY` cap that does not exist) rejected by the checker with a precise reason, sent back, and replaced by a claim that passes, all visible in the trace.
- Zero runtime dependencies: the schema validator, BM25, retries, rate gate and checker are a few hundred lines each, with tests.

## What we learned

Checking where a claim comes from is cheap, deterministic and catches a lot; checking whether the claim follows is a different, harder problem, and it is better to say so plainly than to imply it.

## What's next

- A measured evaluation with real models on real repositories: how many claims the checker rejects, and how many of those were really wrong.
- Fetching a repository snapshot straight from GitHub, and posting the note as a draft comment after a human approves it.
- An entailment check for the reply's prose, clearly marked as a model judgement rather than a deterministic check.

## Limits

- The checker proves location, not reasoning.
  A claim that quotes the right line and draws the wrong conclusion in plain words passes.
- The draft reply is checked for what it names (code names, numbers, lines, paths, issue numbers), not for what its plain words say; it must be read before posting.
  The app never posts anything.
- Live mode is tested only against fake endpoints; it has not been run against a real provider by this project, and prompt quality with real models is unmeasured.
- Snapshots are held in memory (up to 2,000 text files of up to 200 KB each); retrieval is BM25 only.

## Built with

typescript, node.js, vite, vitest, playwright, github-actions, github-pages, bm25, llm, ai-agents

## Try it out

- Live: https://bananatruck.github.io/triage-desk/
- Code: https://github.com/bananatruck/triage-desk
