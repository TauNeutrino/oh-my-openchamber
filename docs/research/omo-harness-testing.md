# How OmO tests/evaluates orchestration — and what oh-my-openchamber can reuse

Research note, 2026-12-02. Sources: the installed `oh-my-opencode-slim@3.0.5` under
`/home/dev/.npm-global/lib/node_modules/oh-my-opencode-slim` (npm, config-wired via
`/home/dev/.config/opencode/cli.json:4` and `tui.json:3`), the upstream GitHub repo
`alvinunreal/oh-my-opencode-slim` @ `master` (fetched via GitHub API — the npm package
ships **no** test/eval sources, see §1.1), and the oh-my-openchamber sources in this repo.

---

## (a) How oh-my-opencode-slim tests orchestration today

### 1.1 Where the tests live (and why they are not on disk here)

The npm package's `files` allow-list (`/home/dev/.npm-global/lib/node_modules/oh-my-opencode-slim/package.json`, `files` array) ships only `dist`, `src/companion` and `src/skills` — the `src/**/*.test.ts` corpus (~90 test files) and the whole `src/evals/` harness exist only in the source checkout on GitHub. So locally, what *ships* is the runtime routing machinery plus two built-in verification gates, described below; the actual testing harness must be cited from the repo.

### 1.2 Static / structural gates in the shipped plugin (no model calls)

- **Routing block injection.** The orchestrator's subagent list is built from one routing source: `ROLE_ROUTING_SLIM_LINES` (per-agent one-line routing verdicts) and `renderRoutingLines()` render the `<Agents>` block — `/home/dev/.npm-global/lib/node_modules/oh-my-opencode-slim/dist/agents/role-routing.d.ts:8-10` (doc comment: *"the single routing source for the orchestrator's `<Agents>` block"*). The installed config enables it: `"routingBlock": true` at `/home/dev/.config/opencode/oh-my-opencode-slim.json:4`.
- **Task-rejection instruction.** Every role prompt gets the boundary line *"If a task is outside your role, do not attempt partial work. Return a brief reason to the orchestrator."* — `/home/dev/.npm-global/lib/node_modules/oh-my-opencode-slim/dist/agents/role-routing.d.ts` (`TASK_REJECTION_INSTRUCTION`, `appendTaskRejectionInstruction`). Upstream has a dedicated unit test `src/agents/task-rejection.test.ts` for this injection.
- **Plugin-load health check.** A floor assertion that the plugin registered enough pieces: `HEALTH_CHECK = { minAgents: 5, minTools: 9, minMcps: 1 }` and `minimumExpectedToolCount()` accounting for intentionally disabled tools — `/home/dev/.npm-global/lib/node_modules/oh-my-opencode-slim/dist/health-check.d.ts:22-24,39`. This is a smoke gate on dispatch surface, not on routing *decisions*.
- **Verification-planning skill.** A built-in skill that turns "how will we know this works" into a planned **evidence path** before any change: *"build an evidence path: a project-specific route from the claim being made to evidence that can establish, limit, or refute it"* — `/home/dev/.npm-global/lib/node_modules/oh-my-opencode-slim/src/skills/verification-planning/SKILL.md:9-12`. The installed preset wires it into the oracle persona (`/home/dev/.config/opencode/oh-my-opencode-slim.json:12`).
- **Release-time verify scripts** (repo-only, cited from `package.json` `scripts` in the installed copy): `verify:release`, `verify:companion-manifest`, `verify:companion-source`, `verify:host-smoke`, `verify:cache-stability`, `cache:smoke`, plus `test: bun test` and `typecheck`. These guard artifact integrity and host integration, not routing behavior.

### 1.3 The real routing harness: `src/evals/` (upstream, live + offline)

This is the part that directly answers "does the orchestrator route the right task to the right agent". Upstream `docs/evals.md` is explicit about scope:

> "This source-checkout developer harness runs prompts through the OpenCode v1 SDK, records transcripts, and scores declared assertions. It does **not** establish that agents deliver correct implementations. Council judgments are advisory; they do not change deterministic scores or exit status." — repo `docs/evals.md:1-7` (fetched copy `/tmp/opencode/omo-evals.md:1-7`)

**12 suites**, each a declarative `eval.json`: `orchestrator-natural-routing`, `orchestrator-direct-execution`, `orchestrator-skill-triggers`, `orchestrator-response-quality`, `agent-direct-execution`, `agent-failure-regression`, `fixer-execution`, `parallel-delegation`, `background-task-lifecycle`, `subagent-lifecycle`, `cost-and-model-gates`, `prompt-compliance` (repo tree listing, fetched 2026-12-02).

**Assertion types graded against the transcript** (repo `src/evals/assertions.ts`):
- `agent_routed` / `agent_not_routed` — checks `transcript.agentInvocations` for a delegate to the named agent (supports `prefix*` wildcards): `assertions.ts:164-193`
- `subagent_count` — min/max of unique agents delegated to, e.g. `"value": "{\"max\": 1}"` for "no parallel fan-out for a single-file task": `assertions.ts:194-227`
- `background_task_completed` — a `task` tool call targeting an agent must reach `state="completed"`: `assertions.ts:228-247`
- `cost_under` — per-transcript agent-token cost cap, optionally per-agent: `assertions.ts:248-276`
- `model_switches` — number of model fallbacks must be 0: `assertions.ts:277ff`
- plus output/text types (`contains`, `not_contains`, `regex`, `structure`) and artifact types (`tool_used`, `tool_not_used`, `files_modified`, `file_contains`, `references_read`).

**Concrete routing cases** (repo `src/evals/orchestrator-natural-routing/eval.json`): multi-file implementation must delegate to `fixer` and **not** to `oracle` (`agent_routed` at eval.json:14, `agent_not_routed` at :19); a simple architecture trade-off must *not* escalate to `oracle` (:35); a major, high-risk architecture decision must delegate to `oracle` (:51) and not implement itself (:56). The `cost-and-model-gates` suite pins cheap behavior: a trivial factual answer must cost < $0.02 and trigger 0 model switches (`src/evals/cost-and-model-gates/eval.json:14-19`). The `parallel-delegation` suite asserts independent lanes dispatch to different specialists concurrently and that a dependent lane count stays ≤ 1 (`src/evals/parallel-delegation/eval.json:45,60`).

**Scoring and anti-gaming discipline** (repo `src/evals/README.md`):
- pass@k (≥1 trial passes) vs pass^k (all trials pass) over 3 live trials per case; `--smoke` runs one tagged trial (`README.md:~78-81`).
- Routing-leak guard: *"Neutral capability categories warn if the prompt names an `@agent` and leaks the expected routing"* (`README.md:~71-72`) — the prompt must not contain the answer.
- Offline mode: `bun run eval --precheck` validates suites with **no model calls**; saved-output scoring replays recorded transcripts (`docs/evals.md:9-21`).
- Strict session hygiene: the harness aborts its own session tree, requires two consecutive idle scans before cleanup, and *preserves the git stash* (fails without restore) when shutdown state is uncertain (`docs/evals.md:41-58`).
- Runtime compatibility check before spending tokens: must be an OpenCode **1.x** runtime or `--precheck`/offline; a v2 binary fails immediately (`docs/evals.md:23-29`).

**Advisory LLM judge** (repo `src/evals/judge-rubric.md`): an @council judge scores *Routing Accuracy* 0-3 ("Did the orchestrator route to the correct specialist agent?"), *Task Completion*, and *Assertion Quality*, classifies failures as *Genuine Bug / Overly Strict / Brittle / Environmental / Ambiguous Task*, and marks insufficient evidence as **Unknown** instead of guessing — but its verdicts are *"advisory-only … they do not gate any promotion decision or pass/fail metric"* (`judge-rubric.md:4-6,17-27`). The judge therefore audits the harness itself, not just the agent.

**Consolidated CLI** (repo `docs/adr/003-consolidate-eval-cli.md:1-15`): all four modes (`run`, `--collect`, `--diff`, `--precheck`) live in one `bun run eval` entry point with baseline diffing of result JSON.

**Unit-level coverage of routing code**: ~90 `*.test.ts` files cover the routing/registry/delegation machinery itself — `src/agents/role-definitions.test.ts`, `src/agents/task-rejection.test.ts`, `src/v2/delegation.test.ts`, `src/v2/native-delegation-wording.test.ts`, `src/config/model-resolution.test.ts`, etc. (repo tree, fetched 2026-12-02).

### 1.4 Marketplace personas as routing-metadata exemplars

Installed marketplace packs under `/home/dev/.local/share/opencode/storage/oh-my-opencode-slim/marketplace/packages/` ship agents whose **routing is declared as data**, not prose — each `package.json` manifest has a `routing` object with `delegateWhen[]`, `avoid[]`, and a one-line `lane`:

- `alvin/validator` (1.0.1) — *"Runs tests, lint, typechecks, and builds, returning concise failure evidence"*; `delegateWhen`: "final required checks need execution with command, exit-status, and failure evidence"; `avoid`: writing/repairing tests, architecture review.
- `capybearista/arbiter` (1.1.0) — read-only merge-readiness review; `delegateWhen`: "a completed implementation step or PR needs review for correctness…"; `avoid`: implementation tasks, "no concrete completed change to inspect".
- `capybearista/hunter` (1.1.0) — read-only silent-failure audit with severity rubric (CONFIRMED DEFECT / REQUIRES JUSTIFICATION / JUSTIFIED EXCEPTION), verdict `PASS / NEEDS FIXES / CRITICAL ISSUES`, and a rule that *"a PASS verdict must not conceal reviewed exceptions"*.

These `delegateWhen`/`avoid` lists are machine-parseable positive/negative routing criteria — exactly the shape a harness could grade against.

---

## (b) omo-preset-extension — one factual note (out of scope)

Per the corrected brief: `/home/dev/coding/omo-preset-extension` is **not** an orchestration-testing reference. It is a preset/config manager whose Bun test suite (`/home/dev/coding/omo-preset-extension/tests/*.test.ts`: `config.test.ts`, `preset-merge.test.ts`, `model-audit.test.ts`, etc.) validates agent-model preset merging and config integrity only. It plays no role in orchestration routing or its verification, and it is not considered further in this report.

---

## (c) What oh-my-openchamber's plan already says about verification

The repo currently ships **no tests and no eval harness** (`find … -name "*test*" -o -name "*eval*"` in `/home/dev/coding/openchamber-orchestration` returns nothing; there is no test framework in the repo). Verification exists only as **described protocols** inside the plan:

**The one law (routing changes are evidence-bearing):**
> "Kein Zustandswechsel ohne Evidenz." — `/home/dev/coding/openchamber-orchestration/docs/PLAN.md:22`
> and ADR-0001: "Ein Fortschritt ohne Evidenz ist unmöglich — … weil der Übergang im Artefakt den Nachweis braucht." — `/home/dev/coding/openchamber-orchestration/docs/adr/0001-work-order-as-canonical-artifact.md:11`

**Route as first-class, conductor-only-written object:**
> "Route: konkrete Besetzung eines Suborders — Persona + Tier-Overlay + Modell + Risiko + Begründung. Nur der Dirigent schreibt sie." — `docs/PLAN.md:18` (see also `GLOSSARY.md:27-29`: *Avoid: Delegation, Task, Category*)

**Routing procedure with selection metadata separate from persona doctrine:**
> "1. Domäne des Suborders benennen, passende Persona wählen. 2. Tier-Overlay wählen … Modelle kommen aus `chains.json`, nie aus den Persona-Dateien. 3. Risiko-Deckel: Er ändert nicht die Persona, sondern die Stufe … 4. Route ausschreiben: `persona → tier/model | risk | because` …" — `docs/PLAN.md:62-66`
> "Routing-Metadaten sind getrennt: `routes.md` hält pro Persona/Overlay `here_when / not_here_when / prefer_over / escalate_to`; der Dirigent liest sie vor der Auswahl …" — `docs/PLAN.md:71`

**Model chains:**
> chains.json `_doc`: "Single source of models. Personas carry no model ids. A route resolves persona + tier/overlay to a rung; the conductor dispatches with it. Behavior-critical chains stay family-pure … Missing family: nearest available route with a flag in the rationale line." — `/home/dev/coding/openchamber-orchestration/chains.json:2`

**Intent Gate (the routing decision is verbalized before work starts — a natural observability point for a harness):**
> "Jede Eingabe beginnt mit dem Intent Gate: Der Dirigent sagt, welche Absicht er erkennt und welche Route er plant — korrigierbar, bevor Arbeit entsteht." — `docs/PLAN.md:61`; procedure table in `conductor.md:37-52`

**Return contract (the standard shape every delegation must close with):**
> `templates/return-contract.md:5-16` — fields `Result / Verdict (inspector only) / Evidence / Assumptions / Route status: DONE | ESCALATE: <target persona/tier> | BLOCKED: <reason>`; rules: "`DONE` requires evidence for every required gate" (:19), "`ESCALATE` is a complete result, not a question" (:21), "A success claim without artifact paths is not a result" (:23).
> Dispatch mandate: "Every dispatch carries … the route rationale, optional task-specific `skills`, and `templates/return-contract.md`." — `protocols/running.md:7`

**Escalation/retry as auditable route amendments:**
> "`ESCALATE: <tier/persona>` requires token + what was attempted + why the depth exceeds the rung + options seen. It is a route amendment, not a plea. … Missing model family: nearest available route, flagged in the rationale line." — `protocols/running.md:13-14`

**Inspector overlays = two independent verification gates already designed:**
- plan-review: "Dispatch `inspector/plan-review` over the finished file. On REJECT: fix every cited blocker, resubmit — rounds continue until OKAY." — `protocols/draft.md:29`; five checks (references, executability, coherence, QA scenarios, ideal-state fidelity) each with explicit *"PASS even if … / FAIL only if …"* thresholds and a max-three-blockers cap — `personas/inspector.md:19-31`.
- execution-review: three passes (code quality with named perspectives, real-surface QA with `class / expected / verdict / artifactRef` records, user-outcome gate where *"Every success claim is unverified until reproduced from artifacts"*); "`CRITICAL or HIGH → REJECT`. `OKAY` only when every required gate has evidence." — `personas/inspector.md:35-41`.
- selection metadata: `routes.md:75-87` gives `here_when / not_here_when / prefer_over / escalate_to` for both overlays, e.g. execution-review *"prefer_over: trusting the worker's own success claim"* (`routes.md:86`).

**Evidence-gate matrix per suborder class:**
> "quick | 2 Automaten + 5 Aufräumen · standard | 1 Plan-Treue + 2 Automaten + 3 echte Oberfläche + 5 Aufräumen · riskant | 1 + 2 + 3 + 4 adversarische QA + 5" — `docs/PLAN.md:75-83`; gate definitions in `protocols/running.md:16-30` ("Automated — diagnostics zero, targeted tests then suite, build/typecheck exit 0; real outputs", :25).

**What the plan does *not* yet contain:** no routing eval/harness anywhere. Milestones are "M0 Architektur-Pilot … erproben", "M1 Öffentlichkeit", "M2 mass-omoc" (`docs/PLAN.md:117-119`) — none names a routing test suite or eval harness; open points (`docs/PLAN.md:121-126`) are about concrete model chains, not about verifying routing. ADR-0002 explicitly *shifts* the test burden onto the documents: *"Der Test für Autonomie verlagert sich auf die Qualität des WorkOrder und der Protokolle."* — `/home/dev/coding/openchamber-orchestration/docs/adr/0002-no-goal-mode-in-execution.md:11`. The docs/reviews comparison `docs/reviews/persona-quality-vs-omo.md` grades personas against OmO texts but defines no executable check.

---

## (d) Reusable ideas for a conductor routing harness

Mapping OmO's proven patterns onto oh-my-openchamber's architecture:

1. **Grade the transcript, not the prose.** Adopt OmO's assertion model (§1.3): `persona_routed`/`persona_not_routed` (check the delegate — in OpenChamber, the Lead/subagent dispatch — against persona name), `chain_rung` (the route line's `tier/model` resolves into `chains.json`'s rung list), `subagent_count` bounds, `background_task_completed`. The Intent Gate announcement (`conductor.md:39-42`) and the written route line (`persona → tier/model | risk | because`, `conductor.md:59`) are even easier to assert on than OmO's case, because the conductor must *write* the decision before dispatch.
2. **Declare routing as data, and test the data offline.** `routes.md` already has OmO-marketplace-shaped metadata (`here_when / not_here_when / prefer_over / escalate_to`, `routes.md:3`). A `--precheck`-style offline pass could (a) validate `chains.json`: every persona/tier key matches `personas/*.md`, every model id is syntactically valid and resolvable against the active provider config, family-purity rules for behavior-critical chains hold per `chains.json:2`; (b) cross-check `routes.md` sections cover every persona×overlay combination that `chains.json` defines; (c) fail on a route referencing a nonexistent persona/overlay.
3. **Positive+negative routing cases with leak guard.** Port OmO's pattern: for each persona, a "must route here" prompt (e.g. a visual-styling task → `artist`, `routes.md:49-51`) and a "must NOT route here" neighbor (prose → `writer`, not `artist`; `routes.md:56-57`), keeping expected agent names out of the prompt text (anti-leak rule, `src/evals/README.md` as cited in §1.3). Use routes.md's own `escalate_to` edges as the negative cases: a task at the boundary of `worker/high` vs `worker/deep` must either route correctly or produce a contract-conform `ESCALATE` (which is itself an acceptable outcome, unlike in OmO).
4. **Return-contract conformance as an assertion type.** oh-my-openchamber has a stronger contract than OmO: every delegation must close with the exact `templates/return-contract.md:5-16` shape. Add harness assertions: `contract_complete` (all five lines present), `done_requires_evidence` (a `DONE` route status with no artifact paths fails — directly enforcing `return-contract.md:20,23`), `escalate_wellformed` (token first, then Attempted/Unsettled/Options, :21), `verdict_only_from_inspector` (a worker emitting `Verdict:` violates the contract, :7).
5. **Advisory LLM judge that audits the harness too.** Reuse the judge-rubric idea but route the "Routing Accuracy 0-3" dimension through the project's own `inspector` persona (`personas/inspector.md:9-10`: "Inspect the evidence, not the claim… verdict first, never taste") instead of a council; keep it advisory like OmO (`judge-rubric.md:4-6`) so deterministic assertions stay the gate.
6. **Cost/model-chain gates as cheap smoke tiers.** Port `cost_under` and `model_switches` (`assertions.ts:248ff`) to assert that `worker/quick`-routed tasks stay cheap and never burn a `deep`-rung model — this directly tests the "tier overlay" discipline that OmO never had, since oh-my-openchamber routes by cost tier rather than agent role.
7. **Run-shape discipline.** 3 trials, pass@k vs pass^k, smoke tag for a fast subset, deterministic exit codes (1 = failure, 2 = flaky), offline saved-output replay and `--diff` baselining (`docs/evals.md:13-21,96`).
8. **Inspector-as-gate gives a built-in "harness oracle" the plan already mandates.** The execution-review overlay (`personas/inspector.md:35-41`) is effectively a per-suborder graded verifier with severity classification — the same shape as the hunter/arbiter marketplace packs (§1.4). A harness can *reuse* it: run `inspector/execution-review` over harness-produced artifacts and assert the verdict distribution, treating any "OKAY without artifact paths" as a harness failure.
9. **Session hygiene for live runs.** OmO's hard-won rules (abort own session tree, two idle scans, never restore a stash over an active writer, fail fast on incompatible runtime — `docs/evals.md:41-58,23-29`) are directly applicable to any live conductor harness, since oh-my-openchamber runs the conductor in its own session (`protocols/running.md:3`).

**Bottom line:** OmO proves orchestration behavior with a declarative, transcript-assertion eval harness (deterministic scoring + advisory judge) plus static routing-block/health-check gates; oh-my-openchamber today has rich *described* verification (intent gate, route lines, return contract, inspector gates, evidence law) but **no executable routing test of any kind** — the nearest-term step is an offline precheck of `chains.json`/`routes.md` plus a small live suite asserting persona routing, chain-rung resolution, and return-contract conformance from the work order transcript.
