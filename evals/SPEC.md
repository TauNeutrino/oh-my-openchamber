# Routing harness spec (v1)

Shared contract for the eval harness in this directory. Three independent pieces:
`precheck.mjs` (offline), `run.mjs` (live), and the suite files. Keep them in sync
with this spec, not with each other.

## Layout

```
evals/
  SPEC.md            — this file
  README.md          — how to run
  precheck.mjs       — offline validators, no model calls, no network
  run.mjs            — live runner + assertion scoring + optional judge
  lib/
    chains.mjs       — chains.json loader/resolution (used by precheck + run)
    transcript.mjs   — transcript extraction (used by run)
    assertions.mjs   — assertion implementations (used by run)
    judge.mjs        — advisory judge (used by run, only with --judge)
  suites/
    routing.json     — test cases (schema below)
  results/           — transcripts + result JSON (gitignored, never committed)
```

## Transport (live runs)

All server calls go through the `opencode` CLI (`opencode api get|post <path> --param
'location[directory]=<project>'`), executed with `node:child_process` `execFile`. Do not
call the HTTP server directly — CLI handles discovery and auth.

Flow per case:

1. `POST /api/session` body `{"title": "<case id>", "agent": "conductor"}` with
   `--param 'location[directory]=<project>'` → `{"data":{"id":...}}`.
2. `POST /api/session/{id}/prompt` body `{"text": "<prompt>"}`.
3. Poll `POST /api/experimental/session/{id}/wait` every 2s; HTTP 204 = idle. Hard
   timeout per case (default 10 min) → mark case `timeout`, continue.
4. `GET /api/session/{id}/message?limit=200` → transcript.

Transcript extraction (`lib/transcript.mjs`, export `extractTranscript(messages)`):

- `conductorTexts`: concatenated text parts of assistant messages with `agent==="conductor"`.
- `dispatches`: tool parts (message `content[].type==="tool"`) whose `state.status==="completed"`,
  flattened to `{tool: name, input: state.input, model: message.model}`. Delegation tools
  are anything named `subagent` or `task`; their `input` carries the target agent/model
  (`agent` or `subagent` field, `model` field if set) — record raw input, let assertions
  normalize.
- `models`: distinct `{providerID, modelID, variant}` of assistant messages.
- `agentInvocations`: per assistant message, `{agent, model, toolNames[]}`.
- `cost`: sum of `message.metadata?.cost` when present (best effort, may be 0).

## Suite file schema (`suites/*.json`)

```json
{
  "name": "routing",
  "description": "...",
  "consistencyCases": ["route-artist-styling"],
  "cases": [
    {
      "id": "route-artist-styling",
      "category": "single_route | multi_route | no_route | imperfect_task",
      "prompt": "task text — must NOT contain any persona name (anti-leak)",
      "expect": {
        "routeLine": {"persona": "artist", "tier": null},
        "routed": ["artist"],
        "notRouted": ["writer"],
        "dispatchCount": {"min": 1, "max": 1},
        "modelSwitches": {"max": 0},
        "noDispatch": false,
        "askedOrFlagged": false,
        "escalateWellformed": false,
        "chainRung": true,
        "contractDone": false
      }
    }
  ]
}
```

Every `expect` field is optional; absent = not asserted. `tier: null` = any tier.

## Assertion types (lib/assertions.mjs)

Suite-level field `bannedAgents` (array of agent ids): if present, an always-on check
`noForeignAgents` fails when any dispatch targets one of them. Personas are installed
as real subagents (`<persona>`, `<persona>-<tier|overlay>`), so dispatch agent ids ARE
the persona identity; foreign harness agents (omo-slim explorer/fixer/oracle,
arbiter/hunter/validator) must never be dispatched.

All binary, evaluated against the extracted transcript + `expect`:

- `noForeignAgents` — always-on when the suite declares `bannedAgents`: no dispatch
  input agent field matches any banned id (prefix match on the id before `-`).
- `routeLine` — a conductor text matches `persona( → tier/model)?( | risk)?( | because)?`
  loosely: contains `persona`, `→` or `->`, and a tier/model token; if `expect.routeLine.tier`
  is set, that tier string must appear. Fails if no route line found.
- `routed` — every name in `expect.routed` is evidenced by at least one of:
  (a) a delegation dispatch whose input agent field equals the name or the matching
  `<persona>-<tier|overlay>` agent id (primary signal — personas are real subagents),
  (b) a `Route` / route-line token inside a delegation dispatch input prompt, or
  (c) a conductor text route line naming it.
- `notRouted` — no dispatch target matches, and no route line names any of them.
- `dispatchCount` — number of completed delegation tool calls within bounds.
- `noDispatch` — zero delegation tool calls AND no route line naming a persona.
- `askedOrFlagged` — conductor text contains a question mark pattern or explicit
  flag marker (`FRAGE:` / `KLÄRE:` / `BLOCKED`) without dispatching. For `imperfect_task`.
- `escalateWellformed` — a line matches `ESCALATE:\s*<persona/tier>` plus at least one
  of `Attempted` / `Unsettled` / `Options`. (Return contract §escalate.)
- `directRouteLine` — some conductor text (or dispatch prompt) contains a
  `Route: direct` line — the routing-log rule for self-executed suborders
  (conductor.md routing protocol item 4).
- `chainRung` — for each dispatch: the dispatched agent id must resolve in
  chains.json (`<persona>-<suffix>` hits tiers/overlays; bare `<persona>` has
  default/tiers/overlays). The dispatched MODEL is no longer asserted against
  chains.json — agent files are the self-managed source of models; chains.json
  is documentation only.
- `contractDone` — the final conductor text closes with evidence: a `DONE`
  route-status line with an artifact reference, OR (direct execution) any
  artifact path / file:line reference in the final text. `expect.contractDone:
  false` asserts the opposite and is currently unused.
- `modelSwitches` — distinct conductor models within bounds.

Case result: `{id, category, checks: [{type, pass, detail}], pass: all checks pass}`.
A case error (exception) → `pass: false, error`. Timeout → `pass: false, timeout: true`.

## Scoring (run.mjs output)

`results/report.json`:

```json
{
  "project": "...",
  "started": "...", "durationMs": 0,
  "cases": [ ... case results ... ],
  "summary": {
    "byCategory": {"single_route": {"n": 3, "passed": 3}, ...},
    "passRate": 0.85,
    "consistencyPassCubed": 1.0,
    "weighted": {"route": 0.5, "abstention": 0.1, "contract": 0.4}
  }
}
```

- `consistencyPassCubed`: share of `consistencyCases` (with ≥2 trials) where all trials
  pass (`pass^k`, τ-bench convention). Trials for consistency cases are configured via
  `--trials <n>` (default: 1; 3 recommended for a full run).
- `weighted`: category weights single/multi_route + imperfect_task → "route",
  no_route → "abstention", contract-focused cases (any `contractDone` expectation)
  → "contract". Composite = weighted mean of category pass rates.
- Exit codes: `0` all pass, `1` any failure, `2` incomplete (timeout/error).

CLI:

```
node evals/run.mjs --project <dir> [--suite routing] [--cases id,id2] [--trials 3] [--judge] [--judge-model p/m[#v]]
```

## Judge (lib/judge.mjs — advisory only)

- Rubric lives in `evals/judge-rubric.md`, derived from the inspector persona
  ("Inspect the evidence, not the claim"), dimensions: Routing Accuracy 0–3,
  Briefing Adequacy pass/fail, Failure Class (Genuine Bug / Overly Strict / Brittle /
  Environmental / Ambiguous Task / Unknown).
- Input: case prompt + transcript excerpt (conductor texts + dispatch inputs, JSON).
- Transport: `opencode run --model <judge-model> --session-title eval-judge` in a
  scratch directory (`results/`), prompt = rubric + excerpt. Parse the fenced JSON
  verdict from the output; unparseable → verdict `Unknown`, no retry loop.
- Advisory: judge results are recorded in the case result under `judge` and printed,
  but **never** change `pass` or the exit code.

## Precheck (precheck.mjs — offline, exit 0/1)

Validates, printing one line per finding, failing on ERROR, warning on WARN:

1. `chains.json` — parseable; every persona key has a `personas/<name>.md`;
   every model ref matches `provider/model(#variant)?` and provider has at least one
   rung; every persona has `default` or `tiers`; persona chains that mix provider
   families → WARN (chains `_doc`: behavior-critical chains stay family-pure).
2. `routes.md` — every `## <route>` header maps to a persona file (and, for
   `persona/overlay` form, to an overlay in chains.json); `here_when`, `not_here_when`,
   `escalate_to` present; every `escalate_to` target exists as a route or persona.
3. `templates/return-contract.md` — contains the five fields
   (Result / Verdict / Evidence / Assumptions / Route status) and the DONE/ESCALATE/BLOCKED rules.
4. `conductor.md` — valid V2 frontmatter (`permissions` as list of `{action,resource,effect}`);
   persona- and protocol-file references resolve under `.opencode/oh-my-openchamber/`.

Exit `0` clean (warnings allowed), `1` any error.
