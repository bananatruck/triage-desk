# Triage Desk - specification

## Idea

Triage Desk is an issue triage agent for open source maintainers that shows its work: every claim in its triage note links to the file lines or the earlier issue it rests on, and a deterministic checker removes any claim whose cited evidence does not contain what the claim says.

## Who it is for

A maintainer of a small or medium open source repository who gets more issues than they can read carefully.
They want a first pass (kind of issue, likely duplicates, labels, a first reply) that they can check in seconds instead of trusting.

## User flow

1. Open the web app (GitHub Pages, no install, no account).
2. Pick one of the sample issues filed against the bundled synthetic repository `ferryq`, or type a new issue.
3. Pick a mode:
   - Scripted sample (default): the model replies were written by hand for this sample and are replayed by the same pipeline.
     The banner says so on every screen.
     Retrieval, tool calls, schema validation, retries and the evidence checker are the real code.
   - Live: the user's own key for an OpenAI-compatible chat completions endpoint, held in memory in the tab and sent only to the endpoint the user typed.
4. Press Run.
   The run trace fills in as it happens: steps, model replies, schema rejections, tool calls and results, retries, checker verdicts.
5. Read the triage note: kind, component, labels, duplicate verdicts, findings and a draft first reply.
   Every claim shows a checked badge and links to its evidence; clicking it opens the cited lines or the earlier issue with the quote highlighted.
6. Step through the trace with Previous and Next, or download it as JSON.
7. The same pipeline runs from the command line: `node src/cli/main.ts run --issue 41` (scripted) or with `--live`.

## Pipeline

| Step | Who decides | Output (validated against a schema) |
|---|---|---|
| classify | model | kind, component, summary, search terms |
| investigate | model with tools (`search_code`, `read_file`, `search_issues`, `get_issue`) | findings: claims with file or issue evidence |
| check findings | deterministic | each claim verified or rejected with reasons; rejected claims go back to the model once |
| duplicates | BM25 picks candidates, model judges them | verdict per candidate, with a claim quoting the earlier issue |
| check duplicates | deterministic | as above |
| draft | model | labels from the repository's label set, a first reply that may cite only verified claims |
| check draft | deterministic | labels exist, cited claim ids are verified, every code name, number, line, file path and issue number in the reply is backed by a claim it cites |

Every model call goes through one interface (`ModelClient`) with bounded retries for rate limits (honouring `Retry-After`) and server errors, a per-request timeout, a client-side request rate gate and a per-run call budget.
Every step's reply is parsed as JSON and validated; an invalid reply is sent back with the exact validation errors, at most twice, then the run fails with a typed error that the UI shows.

## Out of scope

- Fetching a live GitHub repository or posting anything to GitHub.
  The CLI can build a snapshot from a local checkout and an issues JSON file; the web app ships one synthetic snapshot.
- Judging whether a claim is true about the world.
  The checker verifies that the quoted text is at the cited place and that the code identifiers and numbers in the claim appear in the cited lines; it does not prove the claim follows from them.
- Storing keys, accounts, servers, telemetry.

## Test plan

- Unit tests for the schema validator, JSON extraction, tokenizer and BM25, every tool, every checker rule (one passing and one failing case each), retry policy with a fake clock (429 with and without `Retry-After`, 5xx, 401 not retried, timeout, budget), rate gate, step runner (schema retry, tool loop budget, feedback loop), note rendering and links.
- Scripted end-to-end tests: each scripted sample runs through the full pipeline and the test pins the verified and rejected claims, so a change in the synthetic repository that breaks a citation fails the suite.
- A drift test: every scripted reply is consumed in order and for the step it was written for, or the run fails.
- Live client tested against a fake `fetch`: request shape, key header, error mapping.
  No real provider is called in tests.
- Browser smoke test (Playwright with a system Chromium) on the production build at 1440 and 390 pixels wide: run the sample, open an evidence link, step the trace, keyboard only.
- CI: lint, type-check, tests, build, and the browser smoke test.

## Demo script (at most 3 minutes)

1. The page and the scripted-sample banner; what the app is for (15 s).
2. Pick issue #41 "Job scheduled for next month runs right away", press Run (10 s).
3. The trace fills in: an injected 429 waited out using `Retry-After`, a malformed reply rejected by the schema and corrected, tool calls with their real results (40 s).
4. The checker rejects a finding whose quote is not in the cited lines; the reason goes back to the model, which corrects it (30 s).
5. The note: duplicate of #27 with the quote, labels, findings with line links; click one, the lines open highlighted (30 s).
6. Step through the trace, download it; the CLI running the same pipeline (25 s).
7. Limits in one screen: what the checker proves and what it does not (15 s).
