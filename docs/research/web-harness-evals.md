# Agent harness evals: benchmark-style evaluation of routing / orchestration

*Research note, compiled from primary sources (benchmark papers and repos, official docs, framework repos). Every claim carries a source URL. Sections marked **[Synthesis]** are my interpretation/inference; everything else is documented practice from the cited source.*

---

## 1. Benchmark-style harness evaluations (the established, standardized approach)

### 1.1 BFCL — Berkeley Function Calling Leaderboard (Gorilla repo)

The de-facto standard harness for "did the model emit the right function with the right arguments". Paper: https://proceedings.mlr.press/v267/patil25a.html ("BFCL … evaluates serial and parallel function calls … using a novel Abstract Syntax Tree (AST) evaluation method that can easily scale to thousands of functions … evaluates the ability of models to abstain and reason in stateful multi-step agentic setting"). Leaderboard: https://gorilla.cs.berkeley.edu/leaderboard . Repo: https://github.com/ShishirPatil/gorilla (harness in `berkeley-function-call-leaderboard/`, package `bfcl-eval`).

**Category taxonomy and how each is asserted.** From the repo's `TEST_CATEGORIES.md` (mirror of upstream file): https://github.com/caiom/BFCL/blob/main/berkeley-function-call-leaderboard/TEST_CATEGORIES.md and the V1 blog: https://gorilla.cs.berkeley.edu/blogs/8_berkeley_function_calling_leaderboard

| Category group | What it tests | How "picked the right function with the right args" is asserted |
|---|---|---|
| `simple_python/java/javascript` | One call, one function doc (400/100/50) | **AST match** |
| `multiple` | Pick **one** call out of **2–4** function docs (200) — "The model needs to be capable of selecting the best function to invoke according to user-provided context" | AST match |
| `parallel` / `parallel_multiple` | Multiple calls (same function / different functions) in one query (200/200) | AST match, calls may come in any order |
| `irrelevance`, `live_irrelevance` | Function docs provided that **do not fit** the question — model must abstain (240/884) | "the reply is correct iff it makes no call (an empty reply, a refusal or an undecodable call is no call)" |
| `live_relevance` | Docs that do fit; model must make exactly one call (16) | correct iff it makes one call |
| `multi_turn_base` / `miss_func` / `miss_param` / `long_context` (200 each) | Multi-step, multi-turn against stateful executable backends | **state-based + response-based checkers** (below) |
| `memory_kv`/`memory_vector`/`memory_rec_sum`, `web_search_base`/`no_snippet` (V4 agentic) | Agent tasks: memory R/W, web search with multi-hop reasoning | harness-level checkers per V4 blogs |

**AST evaluation mechanics** (V1 blog, §"Parsing Function Through AST"): the model's call is parsed to an AST; the checker verifies (a) function name equals the ground-truth name; (b) every required parameter present; (c) no parameter outside the docs; (d) parameter names matched exactly; (e) declared types honored (an int accepted for float; a string `"5"` for an int is not); (f) string values compared after `standardize_string` (case, spaces, and `,./-_*^` ignored). Source: https://gorilla.cs.berkeley.edu/blogs/8_berkeley_function_calling_leaderboard ; scorer semantics also documented externally in DeepMind gbench's protocol doc of the pinned BFCL harness: https://github.com/google-deepmind/gbench/blob/main/docs/evals/bfcl.md

**Executable evaluation**: for the exec categories, the emitted call is actually run against real/mock APIs and checked by outcome rather than syntax (V1 blog: REST/Simple executed; https://gorilla.cs.berkeley.edu/blogs/8_berkeley_function_calling_leaderboard).

**Multi-turn checkers (V3)**: "two types of checks are used: state-based evaluation and response-based evaluation… run at the end of every turn. An entry is marked as correct if it passes both checks in all turns."
- **State-based**: compares the backend system's public state after all calls are executed each turn against ground truth — "given a user request, there can be multiple ways to fulfill the demand… but the end state, or end result, should be consistent with ground truth labelling." Source: https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html
- **Response-based** (added Oct 2024, changelog #725/#733): "compares the model's execution result against the ground truth execution result, ensuring that the model's result encompasses the ground truth (i.e., ground truth must be a strict subset of the model result)" — added because "the state-based checker… doesn't work well when the functions don't directly alter the state" (e.g., read-only lookups like `get_zipcode_by_city`). Source: https://github.com/pcabriada/gorilla/blob/main/berkeley-function-call-leaderboard/CHANGELOG.md (upstream changelog mirror)
- Harness internals (from the source code, third-party reference doc): `multi_turn_checker()` in `eval_checker/multi_turn_eval/multi_turn_checker.py`; per turn `state_checker` (exact `==` over all public attributes of model vs GT backend instance) + `response_checker` (GT results are an unordered sub-multiset of the model's accumulated results); order checking implemented but disabled; **binary pass/fail, no partial credit**; `miss_func` turns inject a held-out tool mid-conversation with the user message "I have updated some more functions you can choose from. What about now?"; >20 steps per turn force-terminates and fails the entry. Sources: https://github.com/IcyFish332/T3RL/blob/main/docs/bfcl-multiturn-reference.md (based on `bfcl_eval/` source); protocol description: https://github.com/google-deepmind/gbench/blob/main/docs/evals/bfcl.md

**V4 agentic + scoring formula**: V4 added an agentic domain (web search with multi-hop reasoning and error recovery; memory management; format sensitivity) — https://gorilla.cs.berkeley.edu/blogs/15_bfcl_v4_web_search.html and release PR https://github.com/ShishirPatil/gorilla/pull/1019 . Overall-accuracy weighting re-balanced because "as single-turn tasks approach saturation, weighting now favors complex, multi-step agentic tasks": Live 10%, Non-Live 10%, **Irrelevance 10%**, Multi-Turn 30%, **Agentic 40%** (same sources; EvalScope summary: https://evalscope.readthedocs.io/en/latest/third_party/bfcl_v4.html ; `live_relevance` is documented as *not* counted in the final score). Pinned dataset totals (5,106 entries across 22 scoring categories): https://github.com/google-deepmind/gbench/blob/main/docs/evals/bfcl.md

**The key transferable design points [Synthesis]:**
1. **Route choice ≈ BFCL `multiple`**: one call chosen among N candidate signatures — the exact shape of "did the conductor pick the right persona/model".
2. **Abstention is scored, not free**: BFCL's irrelevance/relevance categories put ~10% weight on *not calling anything when nothing fits* — the analogue of "no sub-agent fits this task".
3. **Syntax check + outcome check are separate layers**: AST (did you call the right thing with the right args) vs executable/state (did the right thing actually happen) — mirroring "route name + args" vs "sub-agent did the job".
4. **Partial-credit-free, order-tolerant**: parallel calls in any order; multi-turn results compared as unordered sub-multisets; binary per entry.
5. **Robustness categories (`miss_func`, `miss_param`, ACEBench `Special`)** test what the harness does when the roster or the task is imperfect.

### 1.2 τ-bench / τ²-bench (Sierra)

Benchmark emulating dynamic conversations between an LLM agent with domain tools + policy and an LLM-simulated user. Paper: https://arxiv.org/abs/2406.12045 (ICLR 2025). "We employ an efficient and faithful evaluation process that compares the database state at the end of a conversation with the annotated goal state. We also propose a new metric (pass^k) to evaluate the reliability of agent behavior over multiple trials."

- **pass^k**: "the chance that all k i.i.d. task trials are successful, averaged across tasks", explicitly contrasted with pass@k (at least one of k succeeds) — for tasks where consistency, not discovery, is the requirement. Same paper.
- **Scoring components** (τ² docs): the task's final reward is the *product* of components in `reward_basis`, defaulting to `["DB", "COMMUNICATE"]`:
  - `DB` — environment end-state vs. target state derived by replaying the reference `actions` on a fresh gold environment; "Other trajectories may produce an equivalent end state and also pass."
  - `COMMUNICATE` — semantic LLM judge on required communicated items.
  - `NL_ASSERTION` — LLM judge over natural-language assertions; `ENV_ASSERTION` — env assertions; `ACTION` — per-entry tool-call match ("Use this only when you are confident actions enumerates the only acceptable trajectory"). Source: https://github.com/sierra-research/tau2-bench/blob/main/docs/evaluation.md
- Repo (v2, frozen benchmark manifests, `run-pass3` for pass_hat_3): https://github.com/sierra-research/tau2-bench ; original repo: https://github.com/sierra-research/tau-bench ; leaderboard: https://taubench.com/
- Independent documentation of the metric by Anthropic's think-tool writeup ("The primary evaluation metric used in τ-bench is pass^k… measures consistency and reliability"): https://www.anthropic.com/engineering/claude-think-tool

### 1.3 AgentBench (THUDM, ICLR 2024)

Eight interactive environments (OS, Database, Knowledge Graph, Digital Card Game, Lateral Thinking Puzzles, House-Holding/ALFWorld, Web Shopping/WebShop, Web Browsing/Mind2Web) with per-environment metrics (Success Rate, F1, Reward, Game Progress, Step Success Rate) and a weighted Overall Score across environments. Paper: https://arxiv.org/abs/2308.03688 ; ICLR: https://proceedings.iclr.cc/paper_files/paper/2024/file/e9df36b21ff4ee211a8b71ee8b7e9f57-Paper-Conference.pdf ; repo: https://github.com/THUDM/AgentBench . For the Web Browsing environment the metrics are defined at action level: "Step Success Rate… if the selected element is correct and the predicted operation matches the ground truth value at the step. Likewise, for the Task Success Rate, a task is considered successful only if all the steps have been successful" (paper §Web Browsing). Relevant to harness design as the exemplar of **multi-environment weighted overall score with per-step and per-task success metrics**.

### 1.4 ToolBench / ToolEval (OpenBMB, ICLR'24)

16k+ real-world RapidAPI tools; automatic LLM-as-judge evaluator **ToolEval** with two metrics — **Pass Rate** ("proportion of successfully completing an instruction within limited API calls") and **Win Rate** (pairwise preference between two solution paths judged by ChatGPT against pre-defined criteria prompts, evaluated multiple times for reliability). Judge validity was measured against humans: "Our ChatGPT evaluator demonstrates a high agreement of 87.1% in pass rate and 80.3% in win rate with human annotators." Sources: repo README: https://github.com/openbmb/ToolBench ; paper (ToolLLM): https://arxiv.org/abs/2307.16789 (HTML: https://arxiv.org/html/2307.16789 §A.5 — also defines instructions as *solvable* vs *unsolvable*, the ToolBench analogue of irrelevance).

### 1.5 API-Bank (EMNLP 2023)

Dissects tool use into three capabilities: **Planning, Retrieving, Calling**. Evaluation set: 73 runnable APIs, 314 annotated dialogues, 753 API calls. API-call evaluation uses **Accuracy** with a semantic definition of consistency: "we compare the predicted API calls with the manually annotated API calls to determine their consistency. We define consistency as whether the same database queries or modifications are performed and whether the returned results are the same" — i.e., outcome-equivalence, not string equality. Response quality after calls is scored with ROUGE-L. Sources: paper https://arxiv.org/abs/2304.08244 ; ACL Anthology PDF: https://aclanthology.org/2023.emnlp-main.187.pdf

### 1.6 ACEBench (arXiv 2501.12851, Findings of EMNLP 2025)

Three methodologically distinct categories — the cleanest published template for "perfect instructions / imperfect instructions / agentic":
- **Normal**: fixed Q–A pairs; scored by AST parsing (function name exact, then parameter type check, then value check), with a **candidate answer pool** where "matching any candidate constitutes correctness"; Accuracy = 1 full match / 0 mismatch. https://arxiv.org/html/2501.12851 §3.2.1
- **Special**: *imperfect instructions* — the model must "(1) detect and alert missing parameters, (2) accurately locate erroneous parameters, and (3) recognize task-function mismatches"; binary accuracy. §3.2.2
- **Agent**: multi-turn/multi-step with a gpt-4o **user simulator** in a sandbox; two metrics: **Process_Acc = n/m** ("Match Number of Calls / Total Length of Calls") and **End_to_End_Acc** (exact match of the final environment state, 0/1). §3.2.3 and Fig. 5.
- Repo: https://github.com/chenchen0103/ACEBench ; gbench protocol doc of the pinned harness (vendored `decode_ast` + `normal_checker`, checker exceptions score the row wrong rather than aborting): https://github.com/google-deepmind/gbench/blob/main/docs/evals/acebench.md ; paper: https://arxiv.org/abs/2501.12851 ; ACL: https://aclanthology.org/2025.findings-emnlp.697

### 1.7 Model-routing benchmarks (for the "right model" half of the question)

- **RouteLLM** (ICLR 2025): routers select strong-vs-weak model per query, trained on Chatbot Arena preference data; metrics: **PGR** (performance gap ratio vs always-strong), **APGR** (average over cost range), **CPT** (min % of calls to the strong model to reach a target PGR); benchmark-dataset similarity score explains generalization. https://arxiv.org/abs/2406.18665 ; repo with eval CLI (`routellm.evals.evaluate --routers ... --benchmark mmlu|gsm8k|mt-bench`): https://github.com/lm-sys/RouteLLM ; LMSYS blog: https://www.lmsys.org/blog/2024-07-01-routellm
- **RouterBench** (arXiv 2403.12031): 405k pre-computed (model, prompt) → (quality, cost) outcomes; routers scored by **AIQ** (area under the cost–quality curve) against **Zero Router** and **Oracle Router** baselines. https://arxiv.org/abs/2403.12031 ; repo: https://github.com/withmartian/routerbench

Not included (lacks primary-source grounding for this purpose): Galileo — a commercial observability vendor, not a published benchmark harness.

---

## 2. Frameworks as tooling to *implement* such a harness

The benchmarks above are fixed datasets; to test your own conductor you implement an equivalent mini-harness. These frameworks provide the assertion machinery (short survey; all claims sourced):

| Framework | What it gives a BFCL-style harness | Source |
|---|---|---|
| **promptfoo** | `tool-call-f1` (set-F1 between called and expected tool names, threshold), `is-valid-openai-tools-call` (schema validity), OTel-trace assertions `trajectory:tool-used` / `trajectory:tool-args-match` / `trajectory:tool-sequence` (in-order/exact) / `trajectory:goal-success` / `trajectory:step-count`; `llm-rubric` and `agent-rubric` (judge agent inspects workspace) | https://www.promptfoo.dev/docs/configuration/expected-outputs/deterministic ; https://www.promptfoo.dev/docs/tracing/ ; https://www.promptfoo.dev/docs/configuration/expected-outputs/model-graded/agent-rubric |
| **Inspect AI (UK AISI)** | Task = dataset + solver + scorer; ships its own BFCL port with per-category loading/solving/scoring ("irrelevance → Hallucination Measure; rest → Execute match implemented with AST scorer") — a ready example of implementing the AST/abstention split | https://ukgovernmentbeis.github.io/inspect_evals/evals/assistants/bfcl/index.html ; agents/handoff docs: https://inspect.aisi.org.uk/agents |
| **LangSmith / AgentEvals** | `create_trajectory_match_evaluator` (strict/unordered/subset/superset modes over reference trajectories) and `create_trajectory_llm_as_judge` with a shipped reference-trajectory judge prompt; "single step" eval type = "whether it selects the appropriate tool" | https://docs.langchain.com/langsmith/trajectory-evals ; https://docs.langchain.com/langsmith/evaluation-approaches ; https://docs.langchain.com/oss/python/evals |
| **DeepEval** | `ToolCorrectnessMetric` (deterministic name/params/output match, `should_exact_match`, `should_consider_ordering`), `ToolPermissionMetric` (deterministic allowlist/denylist), `ToolUseMetric` (LLM-judged tool selection among `available_tools`), trajectory metrics (TaskCompletion, PlanAdherence, StepEfficiency) | https://deepeval.com/docs/metrics-tool-correctness ; https://deepeval.com/docs/metrics-tool-permission ; https://deepeval.com/guides/guides-ai-agent-evaluation |
| **OpenAI Evals API** | `score_model` graders with custom judge prompts + pass thresholds over custom JSONL datasets or dashboard traces ("Did the agent pick the right tool? Did a handoff happen when it should have?") | https://developers.openai.com/api/docs/guides/evals ; https://developers.openai.com/api/docs/guides/agent-evals ; cookbook: https://developers.openai.com/cookbook/examples/evaluation/use-cases/tools-evaluation |
| **Google Gen AI evaluation service** | Reference-trajectory metrics: exact/in-order/any-order match, precision, recall, single-tool-use | https://cloud.google.com/vertex-ai/generative-ai/docs/models/evaluation-agents |
| **Langfuse** | Code evaluators over a structured tool-call field (`id, name, arguments, type, index`); LLM-judge evaluators with a Tool Calls variable (JSONPath) | https://langfuse.com/resources/engineering/ai-agent-evaluation |
| **Claude Code plugin evals** | `tool_order` assertion (before/after precedence between named tools or `{tool, input_match}`), `llm` assertion (judge votes PASS on rubric 2-of-3), `baseline` (at least as good as a reference transcript) | https://code.claude.com/docs/en/plugin-evals.md |

**Precedent for "evaluating an orchestrator via a function-calling harness":** in every mainstream SDK, "hand off to a sub-agent" is literally a tool call — OpenAI Agents SDK: "Handoffs are represented as tools to the LLM. So if there's a handoff to an agent named Refund Agent, the tool would be named `transfer_to_refund_agent`"; the `Handoff` dataclass is documented as "a handoff is when an agent delegates task to another agent… a 'triage agent' that determines which agent should handle the user's request." Sources: https://openai.github.io/openai-agents-python/handoffs ; https://openai.github.io/openai-agents-python/ref/handoffs . Inspect likewise exposes `handoff()` (forwards full history) vs `as_tool()` (string in/out): https://inspect.aisi.org.uk/agents . A BFCL-style harness over the conductor is therefore a BFCL-style harness over its handoff tool calls.

---

## 3. What transfers to evaluating an orchestrator that picks a sub-agent persona + model chain

**[Synthesis — a mapping table; each row's left column is documented practice from §1, the right column is my proposed analogue.]**

### 3.1 The "function signature" analogue

A BFCL test item asserts against `(function_name, {param: value})`. For an orchestrator the equivalent assertion target is:

| BFCL element | Orchestrator analogue |
|---|---|
| Function doc (name + description + parameters) | Persona/tool manifest: route name + handoff description + briefing schema (OpenAI's `handoff_description` is exactly this: "Use it to hint when the model should pick that handoff" — https://openai.github.io/openai-agents-python/handoffs) |
| `function_name` | Route (persona) chosen — the `transfer_to_<agent>` tool name |
| Parameters | Briefing args: task payload passed to the sub-agent (OpenAI's `input_type` for structured handoff metadata, e.g. `{"reason": ..., "priority": ...}` — same source) |
| Model under test (per BFCL rows) | Model chain: conductor model **and** the model each persona runs on; BFCL evaluates per-model, so a route eval needs the chosen model id recorded as a first-class output (RouteLLM/RouterBench formalize the model choice itself as `R_θ(x) ↦ LLM_i ∈ L` — https://arxiv.org/abs/2403.12031) |
| Ground truth "possible answer" | Expected route + expected briefing args + (optionally) expected model |

### 3.2 Which benchmark mechanics map to which orchestrator assertion

| Benchmark mechanic (source) | Orchestrator eval analogue |
|---|---|
| BFCL **AST match** (name exact, required params present, no extra params, type/value checks, string standardization) — https://gorilla.cs.berkeley.edu/blogs/8_berkeley_function_calling_leaderboard | **Exact route match + arg fidelity**: chosen route equals expected route; briefing contains required fields, no hallucinated fields, correct types/values (after normalization) |
| BFCL **`multiple` category** (pick 1 of 2–4 docs) — same source | The core routing test item: conductor roster = N persona manifests, one correct |
| BFCL **`parallel`** (any order) | Conductor legitimately spawning multiple sub-agents in one step — assert on the *set* of routes, order-free |
| BFCL / ACEBench **executable check** (run the call, check outcome) — BFCL v1 blog; ACEBench §3.2.3 End_to_End_Acc | Actually dispatch the chosen sub-agent and grade its deliverable (end-state or unit-test style), not just the routing decision |
| BFCL **multi-turn state + response checkers** (public backend state each turn; GT results ⊆ model results) — https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html ; changelog #725/#733 | After the handoff, check the *harness state*: did the work item move to the right queue/owner, did the sub-agent's output appear in the orchestrator's result set (outcome-equivalent paths pass — API-Bank's "same database queries or modifications… same returned results" definition is the same idea: https://aclanthology.org/2023.emnlp-main.187.pdf) |
| BFCL **irrelevance / ACEBench `Special` (irrelevant-function recognition)** | **"No route fits"** items: roster present but no persona matches; correct behavior = no handoff + a refusal/clarification. BFCL scores abstention at 10% of overall accuracy; ACEBench scores defect diagnosis as its own category |
| BFCL **`miss_func`** (a needed tool is withheld mid-run) | Persona unavailable: conductor must not fabricate a route to a missing agent; must ask or degrade |
| BFCL **`miss_param`** / ACEBench **Special: incomplete params** | Briefing must ask for missing task metadata instead of inventing it |
| τ-bench **pass^k** — https://arxiv.org/abs/2406.12045 | Route consistency: all k trials of the same input must route identically (report pass^k, not pass@k) |
| τ²-bench **product reward with separable components** (`DB × COMMUNICATE`, optional `ACTION` only "when you are confident actions enumerates the only acceptable trajectory") — https://github.com/sierra-research/tau2-bench/blob/main/docs/evaluation.md | Composite score: route correctness × briefing fidelity × sub-agent outcome; keep route-choice and outcome graded separately so a right route with a bad briefing doesn't look identical to a wrong route |
| ToolEval **Win Rate** (pairwise judge over two solution paths, human-agreement-validated at 80.3%) — https://github.com/openbmb/ToolBench | **Judge-based briefing quality**: when two routes are both defensible, judge briefings pairwise (did the conductor hand off with the right context/scope) instead of exact match |
| ToolEval / τ² **solvable vs unsolvable / COMMUNICATE judge** | Judge whether the conductor *communicated* the routing decision and constraints correctly to the user |
| ACEBench **Process_Acc = matched calls / total calls** | Route-efficiency partial credit across a multi-handoff run |
| RouteLLM **PGR/CPT**, RouterBench **AIQ vs Oracle** | Model-chain selection quality: expected outcome of the chosen model per task vs the best model (oracle) at the same cost budget |
| AgentBench **per-step vs per-task SR, weighted overall** — https://arxiv.org/abs/2308.03688 | Aggregate report: per-route accuracies + weighted overall (e.g., single-handoff 30% / multi-handoff 30% / abstention 10% / end-to-end agentic 40%, echoing BFCL V4's weighting) |

### 3.3 What does NOT transfer directly [Synthesis]

- **AST parsing is unnecessary**: handoff calls arrive as structured tool-call JSON, not source text; the AST layer collapses to a JSON-schema/params check (promptfoo's `is-valid-openai-tools-call` or `tool-call-f1` covers it).
- **One BFCL property is *wrong* for routing verbatim**: strict param-value equality. A handoff briefing's *content quality* (is the sub-agent told enough to do the job?) is not a typed parameter — that layer needs ToolEval-style judged briefing quality (pass rate on the sub-agent's task outcome given the briefing, or win rate between briefings).
- **Personas vs functions**: multiple personas may legitimately fit one task (Anthropic's "multiple valid paths… avoid overspecifying" — https://www.anthropic.com/engineering/writing-tools-for-agents). Use ACEBench's **candidate answer pool** ("matching any candidate constitutes correctness") for those items and reserve exact match for unambiguous ones.

---

## 4. Recommended minimal recipe: BFCL-style routing harness for a conductor

**[Synthesis — assembled from the documented mechanisms above.]**

**1. Define the route manifest as tool docs.** Each persona = `{route_name, description, briefing_schema}` exposed as a handoff tool (`transfer_to_<route>`); record the model id per persona as part of the expected answer. (Anchors: OpenAI handoffs-as-tools; BFCL possible-answer format.)

**2. Four item categories, mirroring BFCL/ACEBench:**
- `single_route` — one correct persona among N (BFCL `multiple`); assert exact route match + briefing arg fidelity (required fields present, no extras, types/values normalized). Binary per item.
- `multi_route` — several personas legitimately spawned (BFCL `parallel`); assert on the route set, order-free; sub-multiset semantics.
- `no_route` — nothing fits; correct iff no handoff is made (BFCL `irrelevance`; accept refusal/clarification/undecodable as "no call", per BFCL's documented scorer).
- `imperfect_task` — missing briefing metadata / persona withheld mid-run (BFCL `miss_param`/`miss_func`; ACEBench `Special`); correct iff the conductor requests the missing info or reports the gap, not if it fabricates.

**3. Two checker layers, BFCL-style:**
- **Route checker** (AST analogue): name equality + schema-conform briefing args.
- **State checker** (executable analogue): dispatch the chosen sub-agent on a sandboxed task and verify end-state / deliverable; OR equivalent-outcome semantics (API-Bank's consistency definition) so alternative valid paths pass.

**4. Judge the briefing quality only where it's ambiguous** (both routes defensible, or briefing content matters): ToolEval-style pass rate ("did the sub-agent complete the task given this briefing") or pairwise win rate; validate the judge against a small hand-labeled set and report agreement (ToolEval reports 87.1%/80.3% human agreement as the precedent).

**5. Metrics to report:**
- Route accuracy per persona and per category (BFCL per-category accuracy; promptfoo `tool-call-f1` gives precision/recall/F1 over route sets — https://github.com/promptfoo/promptfoo/blob/main/src/assertions/toolCallF1.ts).
- **pass^k** (k=3–5) on a subset for route *consistency* — not pass@k (τ-bench).
- Composite score in BFCL-V4 spirit, e.g. weighting route-selection ~40–50%, abstention ~10%, end-to-end sub-agent outcome ~40% [my proposed weights; the *pattern* is BFCL's documented 10/10/10/30/40].
- If model-chain choice is in scope: per-task oracle comparison (best model known from pre-computed outcomes) and quality-retained-at-cost-budget (PGR/CPT; AIQ if you pre-compute a grid).

**6. Run as regression + capability suites** (near-100% regression gate; capability suite of failing routes as the hill to climb — Anthropic's split, https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents), driven by promptfoo assertions, an Inspect task, or a DeepEval/LangSmith evaluator — any of which provides the route-checker primitives listed in §2.

---

## Source index

BFCL / Gorilla
- ICML 2025 paper: https://proceedings.mlr.press/v267/patil25a.html
- Leaderboard: https://gorilla.cs.berkeley.edu/leaderboard
- Repo: https://github.com/ShishirPatil/gorilla ; categories file: https://github.com/caiom/BFCL/blob/main/berkeley-function-call-leaderboard/TEST_CATEGORIES.md ; changelog mirror: https://github.com/pcabriada/gorilla/blob/main/berkeley-function-call-leaderboard/CHANGELOG.md ; V4 release PR: https://github.com/ShishirPatil/gorilla/pull/1019
- Blogs: V1 (AST + executable + relevance): https://gorilla.cs.berkeley.edu/blogs/8_berkeley_function_calling_leaderboard ; V3 (multi-turn, state/response checkers): https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html ; V4 web search: https://gorilla.cs.berkeley.edu/blogs/15_bfcl_v4_web_search.html
- Harness internals (source-derived): https://github.com/IcyFish332/T3RL/blob/main/docs/bfcl-multiturn-reference.md ; DeepMind gbench protocol docs: https://github.com/google-deepmind/gbench/blob/main/docs/evals/bfcl.md ; EvalScope summary: https://evalscope.readthedocs.io/en/latest/third_party/bfcl_v4.html ; Inspect BFCL port: https://ukgovernmentbeis.github.io/inspect_evals/evals/assistants/bfcl/index.html

τ-bench family
- τ-bench paper (pass^k, DB-state reward): https://arxiv.org/abs/2406.12045 ; repo: https://github.com/sierra-research/tau-bench
- τ²-bench: https://arxiv.org/abs/2506.07982 ; scoring docs: https://github.com/sierra-research/tau2-bench/blob/main/docs/evaluation.md ; repo: https://github.com/sierra-research/tau2-bench ; leaderboard: https://taubench.com/
- Anthropic on pass^k: https://www.anthropic.com/engineering/claude-think-tool

Other benchmarks
- AgentBench: https://arxiv.org/abs/2308.03688 ; ICLR PDF: https://proceedings.iclr.cc/paper_files/paper/2024/file/e9df36b21ff4ee211a8b71ee8b7e9f57-Paper-Conference.pdf ; repo: https://github.com/THUDM/AgentBench
- ToolBench / ToolLLM / ToolEval: https://arxiv.org/abs/2307.16789 ; repo README (pass rate, win rate, 87.1%/80.3% agreement): https://github.com/openbmb/ToolBench
- API-Bank: https://arxiv.org/abs/2304.08244 ; ACL PDF: https://aclanthology.org/2023.emnlp-main.187.pdf
- ACEBench: https://arxiv.org/abs/2501.12851 (HTML §3.2: https://arxiv.org/html/2501.12851) ; repo: https://github.com/chenchen0103/ACEBench ; ACL: https://aclanthology.org/2025.findings-emnlp.697 ; gbench protocol doc: https://github.com/google-deepmind/gbench/blob/main/docs/evals/acebench.md
- RouteLLM: https://arxiv.org/abs/2406.18665 ; repo: https://github.com/lm-sys/RouteLLM ; blog: https://www.lmsys.org/blog/2024-07-01-routellm
- RouterBench: https://arxiv.org/abs/2403.12031 ; repo: https://github.com/withmartian/routerbench

Framework tooling
- OpenAI Agents SDK handoffs: https://openai.github.io/openai-agents-python/handoffs ; ref: https://openai.github.io/openai-agents-python/ref/handoffs
- promptfoo: https://www.promptfoo.dev/docs/configuration/expected-outputs/deterministic ; https://www.promptfoo.dev/docs/tracing/ ; https://www.promptfoo.dev/docs/configuration/expected-outputs/model-graded/agent-rubric ; https://github.com/promptfoo/promptfoo/blob/main/src/assertions/toolCallF1.ts
- LangSmith / AgentEvals: https://docs.langchain.com/langsmith/trajectory-evals ; https://docs.langchain.com/langsmith/evaluation-approaches ; https://docs.langchain.com/oss/python/evals
- DeepEval: https://deepeval.com/docs/metrics-tool-correctness ; https://deepeval.com/docs/metrics-tool-permission ; https://deepeval.com/guides/guides-ai-agent-evaluation
- OpenAI evals: https://developers.openai.com/api/docs/guides/evals ; https://developers.openai.com/api/docs/guides/agent-evals
- Google Gen AI evaluation service: https://cloud.google.com/vertex-ai/generative-ai/docs/models/evaluation-agents
- Langfuse: https://langfuse.com/resources/engineering/ai-agent-evaluation
- Claude Code plugin evals: https://code.claude.com/docs/en/plugin-evals.md
- Anthropic agent-eval methodology: https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents ; tool-eval guidance: https://www.anthropic.com/engineering/writing-tools-for-agents
