# Triage Desk

An issue triage agent for open source maintainers that shows its work.
Given a new issue and a snapshot of the repository, a small pipeline of agent steps classifies the issue, searches the code and earlier issues with tools, judges likely duplicates, and drafts labels and a first reply.
Every claim in the resulting triage note links to the file lines or the earlier issue it rests on, and a deterministic checker removes any claim whose cited evidence does not contain what the claim says.

Live site: https://bananatruck.github.io/triage-desk/

## Try it in one minute

1. Open the live site.
   Its landing page already runs the scripted sample of issue #41 in the hero, ending on the note with the rejected `MAX_DELAY` claim; pause it with "Pause the walkthrough".
   Press **Try the sample** (or open https://bananatruck.github.io/triage-desk/app/ directly): the app opens with "Scripted sample" selected and issue #41 picked.
2. Press **Run triage** and watch the trace fill in: a rate limit waited out, a reply rejected by the schema, tool calls with their real results, a claim rejected by the checker and corrected.
3. In the note, click any evidence button (for example `src/scheduler.ts:13-21`) to see the cited lines with the quote highlighted.

The scripted sample needs no key and calls no model.
Its model replies were written by hand and are replayed through the real pipeline; the app says so on every screen, in the note and in the trace.
The repository it triages, `ferryq`, and all of its issues are synthetic, written for this project.

## What it does

| Step | Who decides | Output, validated against a schema |
|---|---|---|
| classify | model | kind, component, one-sentence summary, search terms |
| investigate | model, calling `search_code`, `read_file`, `search_issues`, `get_issue` | findings: claims with file or issue evidence |
| check findings | deterministic checker | each claim verified or rejected with reasons; rejected claims go back to the model once |
| duplicates | BM25 picks up to 3 candidates, the model judges each | duplicate, related or unrelated, with a claim quoting the earlier issue |
| check duplicates | deterministic checker | as above; a verdict whose claim fails is not reported |
| draft | model | labels from the repository's own label set, and a first reply that may cite only verified claims |
| check draft | deterministic checker | cited claim ids exist and passed; every code name, number, line, file path and issue number in the reply is backed by a claim it cites (rules below); a failing reply goes back to the model once, then the note says "Do not post as is" |

A claim passes the checker only if all of this holds for every piece of its evidence:

- the file exists, the line range is inside it and at most 40 lines long, or the issue exists;
- the quote (at least 8 characters) appears in the cited lines or issue, after normalising whitespace, quote characters, Unicode composition (NFC) and copied line-number prefixes;
- every code identifier the claim mentions (in backticks, or a camelCase, snake_case or multi-word PascalCase word such as `TimeoutOverflowWarning`) appears in what it cites as a whole name, not as part of a longer one, and so does every number (with its sign: `-1` is not backed by `1`), every file path, every `#issue` number and every link (`https://...`, as written);
- every line the claim names (`line 12`, `lines 12-14`, `lines 12 to 14`, `src/a.ts:12`) lies inside a cited range, of that file when it names one; when only an issue is cited, the number must appear in it.

The draft reply is held to the same kind of rule, against the claims it cites (its `[F1]` markers and its `cites` list):

- every code name, number, line, file path, `#issue` number and link in the reply must appear in a cited claim's text or in the text that claim cites (the lines of its files, the title and body of its issues);
- exempt: the claim markers themselves, the numbers of a Markdown list (`1.` or `2)` at the start of a line) and the number of the issue being triaged;
- a claim the reply does not cite backs nothing, even when it passed the checker.

A reply that fails goes back to the model with the reasons, once; if it still fails, the note is marked "Do not post as is" with the reasons.

## How it works

- **One narrow model interface.** `ModelClient.complete(request)` in `src/core/model.ts` has two implementations: `HttpModelClient` for any OpenAI-compatible chat completions endpoint with the user's own key, and `ScriptedModelClient`, which replays hand-written replies and refuses to run out of order, so a sample cannot silently drift from the pipeline.
- **Typed step contracts.** `src/core/schema.ts` is a small runtime validator with static types (no dependency).
  Every reply is parsed from JSON and validated against the step's schema; an invalid reply goes back to the model with the exact errors (for example `result.kind: expected one of bug, feature, question, docs, other, got "defect"`), at most twice, and then the run fails with a typed `StepFailedError`.
- **Tool calls.** Investigation is a bounded loop (6 tool calls by default).
  Tool arguments are validated like replies; a bad call or an unknown file comes back to the model as an error it can act on, not an exception.
- **Retries and rate limits.** `withRetry` retries HTTP 429 (waiting exactly `Retry-After` when given, up to 60 s), 5xx, network errors and timeouts with capped exponential backoff and full jitter; it never retries a refused key or a bad request.
  A client-side `RateGate` spaces requests (30 per minute by default) before the endpoint has to say 429.
  A per-run budget (30 model calls) and a per-request timeout (60 s) bound cost and time.
  Cancel works at any point.
- **Retrieval.** BM25 over overlapping 24-line windows of every file (overlapping hits are joined) and over earlier issues, with identifiers split on camelCase and snake_case.
- **Prompt injection.** Issue text, the earlier issues the duplicate step judges and tool results are fenced as data (`<issue>`, `<candidate>`, `<tool-result>`) and the prompts say not to follow instructions inside them.
  A closing tag written inside the fenced text (`</issue>`) is broken up, so the text cannot end its own fence.
  A model steered by a hostile issue still cannot cite a quote, file, line, identifier, number, issue or link that is not there, because the checker rejects it.
  It can still pass a claim that quotes the right text and draws a wrong conclusion from it (see Limits).
- **Trace.** Every step, model call, retry, rate wait, schema rejection, tool call and result, checker verdict and feedback message is an event with a sequence number and time.
  The web app shows it live, steps through it, replays it, and saves the whole run (trace and note) as JSON that it can open again.
  Token usage is summed when the endpoint reports it.
- **Everything except the model's text is deterministic TypeScript with no runtime dependencies.**

```
src/core/      schema, types, text, retrieval, tools, checker, model, agent (step runner), prompts, pipeline, trace, render
src/samples/   the scripted replies for the three sample issues
src/data/      the ferryq snapshot, generated from samples/ferryq by scripts/build-sample.ts (a test fails if it drifts)
src/cli/       the command line and the snapshot builder
src/web/       the static site (no framework): landing page (landing.ts, walkthrough.ts), app (main.ts) at app/, and privacy page (privacy.ts) at privacy/
samples/       the synthetic ferryq repository, its earlier issues and the three new issues
scripts/       static server, browser smoke test, sample generator, demo recorder
tests/         Vitest suites
```

## Run it

Needs Node.js 22.18 or later (it runs the TypeScript sources directly) and pnpm.

```sh
pnpm install
pnpm dev                                   # landing page at http://localhost:5173/triage-desk/, the app at .../triage-desk/app/
node src/cli/main.ts run --issue 41        # the same pipeline on the command line, scripted
node src/cli/main.ts run --issue 43 --note note.md --trace trace.json
```

A live run with your own key, from the command line (the key is read only from the environment):

```sh
export TRIAGE_DESK_API_KEY=...            # your key
MODEL=your-model-name                     # the model name your endpoint expects
node src/cli/main.ts run --issue 42 --live --model "$MODEL"
```

Optional: `--base-url` for another OpenAI-compatible endpoint (default `https://api.openai.com/v1`), and `--json-mode` to ask it for JSON replies.

Triage your own repository: build a snapshot from a local checkout and its issues, then run live from the command line, or load the snapshot in the web app ("Load your own repository snapshot") and run there with your key.
The snapshot builder reads text files only, skips dependency and build folders, Python virtual environments, tagged cache folders and lockfiles, and does not follow symbolic links, so nothing outside the checkout is read.

```sh
REPO=you/your-repo                        # the repository on GitHub
SHA=$(git -C ../your-repo rev-parse HEAD) # the commit of your local checkout
gh issue list --repo "$REPO" --state all --limit 500 --json number,title,body,state,labels > issues.json
node src/cli/main.ts snapshot --dir ../your-repo --issues issues.json --name your-repo --out your-repo.json \
  --blob-url "https://github.com/$REPO/blob/$SHA" --issues-url "https://github.com/$REPO/issues"
node src/cli/main.ts run --snapshot your-repo.json --issue-file new-issue.json --live --model "$MODEL"
node src/cli/main.ts run --snapshot your-repo.json --issue 123 --live --model "$MODEL"   # an issue already in the snapshot
```

Checks, the same as CI:

```sh
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm smoke
```

`pnpm test` runs 171 Vitest unit tests across 16 files.
`pnpm smoke` runs 86 browser checks against the production build in Chromium at 1440 and 390 pixels wide: the landing page (the hero runs sample #41 to the note with the rejected claim, pauses and plays again, every piece of the product carries the sample disclosure, zero external requests, Try the sample opens the app with sample #41 selected, and with reduced motion the hero is a still), the privacy page (zero cookies, zero browser storage, zero external requests, no horizontal scroll), SEO and static discovery files (canonical links, Open Graph image, JSON-LD, `robots.txt`, `sitemap.xml`), then in the app a keyboard-only run of sample #41, the status line announcing the claim the checker rejects, evidence dialog and focus returning to its button, visible focus on the file-loading labels, trace stepping, no horizontal scroll, no page errors, then live mode in the browser against a fake endpoint served by the test, and loading a snapshot.
Set `CHROMIUM_PATH` if Chromium is not found.

## Live mode and your key

- The key is typed into a password field and kept in the tab's memory; it is not stored, and it is gone on reload.
- It is sent only as the `Authorization` header of requests to the endpoint you type.
  It is never written into the trace, the note or a saved run (a test checks this).
- The endpoint must accept requests from a browser (CORS).
  If it does not, use the command line.
- Plain `http` is refused except for `localhost`, so a local model server works.

## Limits

- **The checker proves location, not reasoning.** It verifies that the quoted text is at the cited place and that the identifiers, numbers, paths and issue numbers in a claim appear in what it cites.
  A claim that quotes the right line and draws the wrong conclusion in plain words passes.
  The note says "checked", not "true".
- **The reply is checked for what it names, not for what it says.** Its code names, numbers, lines, paths and issue numbers must be backed by a claim it cites, but a sentence of plain words with none of those is not checked.
  Read it before posting; the app never posts anything.
- **A product name in PascalCase counts as a code name.** A claim or reply that writes `GitHub` without it being in the cited text is rejected; this is a false rejection the feedback lets the model fix.
- **Numbers must be written as in the source.** A claim that converts units ("30 seconds" for `30_000`) is rejected.
  The feedback tells the model why, but it is a false rejection.
- **No live model run is shown in this repository or its demo.** Live mode is tested against fake endpoints only (in unit tests and in the browser smoke test); it has not been run against a real provider by this project.
  Prompt quality with real models is unmeasured.
- **Small repositories.** The snapshot holds file text in memory (up to 2,000 text files of up to 200 KB each).
  An issue body longer than 20,000 characters is cut to that length, with a note at the end saying so; GitHub allows up to 65,536.
  There is no embedding search; BM25 misses synonyms.
- **The sample is synthetic.** `ferryq` and its issues were written for this project.
  Real issue text from public repositories was not used, because issue text is owned by its authors and is not covered by a repository's licence.

## The site

The site's root is a landing page; the app is at `app/`, and the privacy notice is at `privacy/` (https://bananatruck.github.io/triage-desk/privacy/).
The product in the landing page's hero is not a recording: it is the real pipeline running the scripted sample of issue #41 in the page (`src/web/walkthrough.ts`), drawn with a live stage rail and the app's own claim rows, on a loop with a docked "Pause the walkthrough" control.
With reduced motion it is a still of the finished note, computed the same way.
The hero, the proof blocks and the window frame all say that the replies are written by hand and that `ferryq` is synthetic.
Colours: drafting paper `#f5f6f8` and proof sheets `#ffffff` with graphite ink `#14181f` (17.8:1 on `#ffffff`, 16.4:1 on `#f5f6f8`), ledger slate `#4c5766` (7.2:1 on `#ffffff`), brass ochre `#9a5608` (5.7:1 on `#ffffff`, 5.3:1 on `#f5f6f8`) for links and focus rings, and checked moss `#15623b` (7.3:1) paired with rejected carmine `#b42318` (6.0:1) reserved exclusively for checker rulings, with full dark-mode parity via `prefers-color-scheme: dark`.

## Third-party software

Triage Desk has no runtime dependencies.
The built site contains only this project's code, the small module loader Vite adds (MIT), and three fonts, self-hosted from their `@fontsource` packages (latin subset, only the weights used): Space Grotesk 500 and 600, DM Sans 400 and 600, and JetBrains Mono 400 and 500, all under the SIL Open Font License 1.1.
The build copies each font's licence into `third-party/` beside the site.

| Font package | Version | Licence |
|---|---|---|
| @fontsource/space-grotesk | 5.3.0 | OFL-1.1 |
| @fontsource/dm-sans | 5.3.0 | OFL-1.1 |
| @fontsource/jetbrains-mono | 5.3.0 | OFL-1.1 |

Development tools, installed from npm and not redistributed:

| Package | Version | Licence | Used for |
|---|---|---|---|
| vite | 8.4.1 | MIT | dev server and build |
| vitest | 5.1.2 | MIT | tests |
| typescript | 6.0.3 | Apache-2.0 | type-checking |
| eslint, @eslint/js | 10.16.0, 10.0.1 | MIT | lint |
| typescript-eslint | 8.74.0 | MIT | lint rules for TypeScript |
| globals | 17.15.0 | MIT | lint globals |
| @types/node | 22.20.7 | MIT | Node type definitions |
| playwright-core | 1.65.2 | Apache-2.0 | browser smoke test and demo recording (no browser download) |

## Status

Working: the pipeline, the deterministic checker, the command line, the web app, three scripted samples, snapshot building and loading, the privacy page, CI, and the Pages deploy workflow.
Not done: a measured evaluation with real models, posting to GitHub, and fetching a repository directly from GitHub.

## Licence

MIT, see [LICENSE](LICENSE).
