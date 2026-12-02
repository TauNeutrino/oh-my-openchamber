---
name: model-chains
description: Safe management of persona agents and their model chains for the oh-my-openchamber conductor. Use when a dispatched persona subagent aborts, errors or stalls on model/provider problems; when chains.json changed and the persona agents must be regenerated; when a persona agent is missing; or when guiding the user through model configuration after every fallback rung failed.
---

# Model chains — agent/model management

Chains live in `.opencode/oh-my-openchamber/chains.json`; persona agents live in
`.opencode/agents/` and were generated from the chains at install time. The chain of
a persona (or persona tier/overlay) is an **ordered fallback list** — rung 1 is the
agent's fixed model, the later rungs exist for this skill's fallback procedure.

## Regenerate agents (after chains.json edits)

```bash
node .opencode/oh-my-openchamber/generate-agents.mjs <projectDir>
```

The script rewrites `.opencode/agents/*.md` from chains.json and the persona doctrine
files. It never touches persona doctrine, routes.md or your work order. Run it after
every chains.json edit, and print which agents got a new model. A changed model only
affects future dispatches; running subagents keep their session's model.

## When a dispatch aborts, errors or stalls

Treat this as a route incident, not a task failure. Procedure:

1. **Classify.** Read the dispatch tool result. Model/provider errors (unknown model,
   401/403, provider timeout, empty stream that repeats across a retry) → this skill.
   Task-content errors → the ordinary ESCALATE path (`protocols/running.md`), not this
   skill. A stall (no output for ~5 minutes on a paid rung) counts as an abort after
   one patient check of the background task state.
2. **One retry, then fallback.** Re-issue the identical dispatch once. If it fails
   the same way, move to the next rung of the persona's chain — do not burn retries
   on a dead model.
3. **Dispatch the fallback.** Two forms:
   - **Temporary (preferred mid-run):** dispatch via OpenChamber's native session
     dispatch with the same persona agent and the explicit next-rung model, e.g.
     session.create with agent `worker-low` and `model` set to rung 2 of its chain.
     Flag the fallback in the route rationale line: `… | fallback: <old> → <new> because <reason>`.
   - **Permanent (after the run or when several suborders are affected):** edit
     `chains.json` (drop the dead model from the rung, or move a healthy rung up),
     then regenerate agents and flag the amendment in the work order. Editing
     chains.json changes every future route — announce it to the user in one line
     before you edit unless the user already asked for the change.
4. **Record.** Every fallback is a route amendment with evidence: what was attempted,
   the exact error, the rung you moved to. The work order's route line shows the
   final route; the rationale carries the fallback history.

## All rungs exhausted — ask the user

If the last rung fails too, stop. Do not invent models. Ask the user and walk them
through the options in this order:

1. **Use a different existing model.** Offer the models currently available to the
   project (OpenChamber model list / the provider's model catalog), matching the
   chain's intent (family, cost tier, capability). On agreement: edit the rung in
   chains.json, regenerate, re-dispatch.
2. **Add a new provider/model.** Guide them: pick the provider id and model id from
   their provider config (`opencode.json(c)` → providers), add a rung entry
   `provider/model#variant` to the persona's chain in chains.json, regenerate. If a
   provider is not configured yet, point them to the provider's `package` +
   `settings.apiKey` entries and let them add credentials outside this skill.
3. **Accept a degraded route.** Downgrade the suborder to a persona/tier whose chain
   still has a healthy rung, flag the reduction, re-split if needed.

After any user decision: edit chains.json once, regenerate agents once, re-dispatch
with the route amendment flagged. Never edit chains.json more than once per decision.
