# oh-my-openchamber

> So that an orchestra sounds good, every musician must play in sync.
> We keep the beat and bring the best out of the instruments.

**oh-my-openchamber** is an agent pack for [OpenChamber](https://docs.openchamber.dev): a conductor, seven personas, and one canonical **work order** — pure configuration and prompt work on OpenChamber's native machinery (leads, knowledge, memory, workflows, worktrees). No plugin code, no second engine.

Where [OmO](https://omo.dev) built its own orchestration machine, oh-my-openchamber writes the score for the machine OpenChamber already ships:

- **One truth:** `.openchamber/orders/<slug>.md` — versioned, reviewable, compaction-safe. The conductor is its only writer.
- **One law:** no state transition without evidence. Workers write immutable evidence files; the conductor writes summary + path.
- **Seven personas:** `seeker`, `worker` (quick/low/high/deep tier overlays), `artist`, `writer`, `academic`, `architect`, `inspector` (plan-review/execution-review overlays), installed both as doctrine files and as thin dispatchable subagents whose models are resolved from `chains.json` at install time. No model ids live in persona files; `chains.json` resolves them per route.
- **Routing metadata:** `routes.md` holds selection gates separately from persona doctrine; routes may carry task-specific `skills`, and every worker returns through `templates/return-contract.md`.
- **Skills:** the pack ships `skills/model-chains` (conductor) and `skills/codegraph` (research). The generated `seeker` agent carries a skill permission: every skill denied except `codegraph`.
- **Four state protocols:** `draft`, `approved`, `running`, `completion`. Planning and execution are phases of one work order, not separate skills.
- **Autonomy:** execution runs in the conductor's own session — no goal mode, no continuation session (ADR-0002). The continuation rule and the work order carry the state; humans are involved only for risk, unresolved blockers, or completion.

## Architecture

![oh-my-openchamber architecture v2](docs/diagrams/architecture-v2.png)

The editable source is [`docs/diagrams/architecture-v2.svg`](docs/diagrams/architecture-v2.svg). The diagram shows the canonical WorkOrder, the conductor as sole writer and executor, the seven personas and their routes, the evidence loop, and OpenChamber's native adapters.

## Install

No installer software, no bash requirement — two ways, both work on Windows, Linux and macOS.

**Let an agent install it** — paste this into any LLM agent session:

```
Install oh-my-openchamber by following the instructions in
https://github.com/TauNeutrino/oh-my-openchamber/blob/main/README.md:
clone the repository, copy conductor.md into <project>/.opencode/agents/,
and personas/, protocols/, templates/, routes.md plus chains.json into
<project>/.opencode/oh-my-openchamber/. Then start a session with the
"conductor" agent and make it a Lead.
```

**Or one command** (needs Node.js):

```bash
git clone https://github.com/TauNeutrino/oh-my-openchamber
node oh-my-openchamber/install.mjs /path/to/your/project
```

Model chains live in `chains.json` — it documents the chains and fallback rungs
per route (reference, not runtime configuration).

**Update:** `git pull` this repository, then re-run `node install.mjs /path/to/your/project`.
The update refreshes persona doctrine, protocols, templates, routes and the skill, and
creates persona agent files under `.opencode/agents/` only where they are still missing —
existing (curated) agent files and an existing `conductor.md` are self-managed and left
untouched. Your existing `chains.json` is likewise preserved as project configuration.
Agent models are managed by the user via the OpenChamber extension panel "oMoC Pack
Manager"; `chains.json` serves as documentation of the model chains and fallbacks.

**Releases:** Users never install from this repo directly — the
[oMoC Pack Manager extension](https://github.com/TauNeutrino/oh-my-openchamber-extention)
installs and updates the pack per project. Pack releases are cut by tagging
(`pack/vX.Y.Z`, see [AGENTS.md](AGENTS.md)); the extension's CI bundles the latest
release, and its panel can pull releases directly for in-place updates.

## Status

M0 architecture pilot: the domain-model-first v2 is in real use for two weeks; the design is documented in [docs/PLAN.md](docs/PLAN.md), the vocabulary in [GLOSSARY.md](GLOSSARY.md), the root decision in [ADR-0001](docs/adr/0001-work-order-as-canonical-artifact.md).

License: MIT.
