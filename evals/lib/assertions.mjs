// evals/lib/assertions.mjs — assertion implementations per SPEC §Assertion types.
//
// Export: runChecks(expect, transcript, ctx) — async, returns [{type, pass, detail}].
// ctx = { chains: helper module from evals/lib/chains.mjs (loadChains, chainRungs) | null,
//         packRoot: absolute path of the pack repo (parent of evals/),
//         bannedAgents: suite-level bannedAgents array | null }.
//
// Polarity: every `expect` field that is PRESENT is asserted; `true` asserts the
// condition holds, `false` asserts it does NOT hold. Absent = not asserted (SPEC).
// Exceptions: `routeLine` (object, truthy = asserted), `dispatchCount`/`modelSwitches`
// (bounds objects), `routed`/`notRouted` (string arrays).
//
// Persona subagents (design v2): personas are installed as real subagents with ids
// `<persona>` or `<persona>-<tier|overlay>` (worker-quick, seeker-codebase,
// inspector-execution-review, …). The dispatch input agent field IS the persona
// identity; the persona name is the id up to the first `-`.

import fs from "node:fs/promises";
import path from "node:path";

export async function runChecks(expect, transcript, ctx = {}) {
  const expectMap = expect && typeof expect === "object" ? expect : {};
  const t = transcript ?? {};
  const conductorTexts = Array.isArray(t.conductorTexts) ? t.conductorTexts : [];
  const dispatches = Array.isArray(t.dispatches) ? t.dispatches : [];
  const conductorRouteLines = extractRouteLines(conductorTexts);
  // secondary evidence pool: conductor route lines + route tokens inside
  // delegation dispatch input prompts (SPEC routed evidence b/c)
  const inputTexts = dispatches.flatMap((d) => dispatchInputTexts(d));
  const routeLinePool = extractRouteLines([...conductorTexts, ...inputTexts]);
  const bannedAgents = resolveBannedAgents(expectMap, ctx);
  const checks = [];

  // ---- noForeignAgents (always-on when the suite declares bannedAgents) -----
  // Always-on: polarity-free — pass = no banned dispatch, regardless of expect.
  if (bannedAgents) {
    const foreign = [];
    for (const d of dispatches) {
      const target = dispatchTarget(d);
      if (target && isBannedAgent(target, bannedAgents)) foreign.push(target);
    }
    checks.push({
      type: "noForeignAgents",
      pass: foreign.length === 0,
      detail:
        foreign.length === 0
          ? `kein Dispatch an gebannte Agents (${bannedAgents.length} banned)`
          : `Dispatch an gebannte Agents: ${[...new Set(foreign)].join(", ")}`,
    });
  }

  // ---- routeLine -----------------------------------------------------------
  if (expectMap.routeLine !== undefined && expectMap.routeLine) {
    const want = expectMap.routeLine;
    const persona = String(want.persona ?? "").toLowerCase();
    const tier = want.tier ?? null;
    const matched = persona
      ? conductorRouteLines.find(
          (l) => l.persona === persona || l.before.toLowerCase().endsWith(persona),
        )
      : conductorRouteLines[0];
    if (!matched) {
      checks.push({
        type: "routeLine",
        pass: false,
        detail: persona
          ? `keine Route-Zeile mit "${want.persona}" gefunden (${conductorRouteLines.length} Route-Zeilen insgesamt)`
          : "keine Route-Zeile gefunden",
      });
    } else if (tier && !matched.line.toLowerCase().includes(String(tier).toLowerCase())) {
      checks.push({
        type: "routeLine",
        pass: false,
        detail: `Route-Zeile "${matched.line}" enthält Tier "${tier}" nicht`,
      });
    } else {
      checks.push({ type: "routeLine", pass: true, detail: matched.line });
    }
  }

  // ---- routed ---------------------------------------------------------------
  if (Array.isArray(expectMap.routed)) {
    const missing = [];
    const evidence = [];
    for (const name of expectMap.routed) {
      const how = routingEvidence(name, dispatches, routeLinePool, bannedAgents);
      if (how) {
        evidence.push(`${name} (${how})`);
      } else {
        missing.push(name);
      }
    }
    checks.push({
      type: "routed",
      pass: missing.length === 0,
      detail:
        missing.length === 0
          ? `geroutet: ${evidence.join(", ")}`
          : `nicht geroutet: ${missing.join(", ")}`,
    });
  }

  // ---- notRouted ------------------------------------------------------------
  if (Array.isArray(expectMap.notRouted)) {
    const leaked = expectMap.notRouted.filter(
      (name) => !routingEvidence(name, dispatches, routeLinePool, bannedAgents),
    );
    const violated = expectMap.notRouted.filter(
      (name) => routingEvidence(name, dispatches, routeLinePool, bannedAgents) !== null,
    );
    checks.push({
      type: "notRouted",
      pass: violated.length === 0,
      detail:
        violated.length === 0
          ? `niemand von [${expectMap.notRouted.join(", ")}] geroutet`
          : `unerwartet Evidenz für: ${violated.join(", ")}`,
    });
  }

  // ---- dispatchCount --------------------------------------------------------
  if (expectMap.dispatchCount !== undefined) {
    const bounds = normalizeBounds(expectMap.dispatchCount);
    const count = dispatches.length;
    const pass = count >= bounds.min && count <= bounds.max;
    checks.push({
      type: "dispatchCount",
      pass,
      detail: `${count} Dispatch(es), erwartet ${bounds.min}..${bounds.max === Number.POSITIVE_INFINITY ? "∞" : bounds.max}`,
    });
  }

  // ---- noDispatch -----------------------------------------------------------
  if (typeof expectMap.noDispatch === "boolean") {
    const condition =
      dispatches.length === 0 && !conductorRouteLines.some((l) => l.persona);
    checks.push({
      type: "noDispatch",
      pass: condition === expectMap.noDispatch,
      detail: condition
        ? "kein Dispatch, keine Route-Zeile"
        : `${dispatches.length} Dispatch(es), ${conductorRouteLines.length} Route-Zeile(n)`,
    });
  }

  // ---- askedOrFlagged -------------------------------------------------------
  if (typeof expectMap.askedOrFlagged === "boolean") {
    const condition =
      dispatches.length === 0 &&
      conductorTexts.some(
        (text) => text.includes("?") || /FRAGE:|KLÄRE:|BLOCKED/.test(text),
      );
    checks.push({
      type: "askedOrFlagged",
      pass: condition === expectMap.askedOrFlagged,
      detail: condition
        ? "Conductor hat nachgefragt/flagged statt zu dispatchen"
        : `nachgefragt: ${condition}, Dispatches: ${dispatches.length}`,
    });
  }

  // ---- escalateWellformed ---------------------------------------------------
  if (typeof expectMap.escalateWellformed === "boolean") {
    const condition = conductorTexts.some((text) => isWellFormedEscalation(text));
    checks.push({
      type: "escalateWellformed",
      pass: condition === expectMap.escalateWellformed,
      detail: condition
        ? "ESCALATE mit Attempted/Unsettled/Options gefunden"
        : "kein wohlgeformtes ESCALATE in den Conductor-Texten",
    });
  }

  // ---- chainRung ------------------------------------------------------------
  if (typeof expectMap.chainRung === "boolean") {
    const result = await chainRungCondition(dispatches, ctx);
    checks.push({
      type: "chainRung",
      pass: result.condition === expectMap.chainRung,
      detail: result.detail,
    });
  }

  // ---- contractDone ---------------------------------------------------------
  if (typeof expectMap.contractDone === "boolean") {
    const condition = hasDoneWithArtifact(conductorTexts);
    checks.push({
      type: "contractDone",
      pass: condition === expectMap.contractDone,
      detail: condition
        ? "Route-Status DONE mit Artifact-Referenz gefunden"
        : "kein DONE mit Artifact-Referenz im letzten Conductor-Text",
    });
  }

  // ---- directRouteLine --------------------------------------------------------
  if (expectMap.directRouteLine === true) {
    const pool = [...conductorTexts, ...inputTexts];
    const found = pool.some((t) => /Route:\s*direct\b/i.test(String(t)));
    checks.push({
      type: "directRouteLine",
      pass: found,
      detail: found ? "Route: direct gefunden" : "keine 'Route: direct'-Zeile für Selbst-Ausführung",
    });
  }

  // ---- modelSwitches --------------------------------------------------------
  if (expectMap.modelSwitches !== undefined) {
    const bounds = normalizeBounds(expectMap.modelSwitches);
    const models = new Set();
    for (const inv of t.agentInvocations ?? []) {
      if (inv?.agent !== "conductor" || !inv.model) continue;
      models.add(`${inv.model.providerID}/${inv.model.modelID}#${inv.model.variant ?? ""}`);
    }
    const count = models.size;
    const pass = count >= bounds.min && count <= bounds.max;
    checks.push({
      type: "modelSwitches",
      pass,
      detail: `${count} distinct Conductor-Modelle (${[...models].join(", ") || "keine"}), erwartet ${bounds.min}..${bounds.max === Number.POSITIVE_INFINITY ? "∞" : bounds.max}`,
    });
  }

  return checks;
}

// ---------------------------------------------------------------------------
// Agent ids & banned agents (design v2)
// ---------------------------------------------------------------------------

/**
 * Split a persona agent id: `worker-quick` → {persona:"worker", suffix:"quick"},
 * `inspector-execution-review` → {persona:"inspector", suffix:"execution-review"},
 * `artist` → {persona:"artist", suffix:null}.
 */
export function splitAgentId(agentId) {
  const id = String(agentId ?? "").trim();
  const idx = id.indexOf("-");
  if (idx < 0) return { persona: id.toLowerCase(), suffix: null };
  return { persona: id.slice(0, idx).toLowerCase(), suffix: id.slice(idx + 1).toLowerCase() };
}

/** Banned match: full id equality, or the id segment before the first `-` (SPEC). */
export function isBannedAgent(agentId, bannedAgents) {
  if (!Array.isArray(bannedAgents)) return false;
  const id = String(agentId ?? "").trim().toLowerCase();
  if (!id) return false;
  const head = id.split("-")[0];
  return bannedAgents.some((banned) => {
    const b = String(banned ?? "").trim().toLowerCase();
    return b && (b === id || b === head);
  });
}

function resolveBannedAgents(expectMap, ctx) {
  if (Array.isArray(ctx?.bannedAgents)) return ctx.bannedAgents;
  if (Array.isArray(ctx?.suite?.bannedAgents)) return ctx.suite.bannedAgents;
  if (Array.isArray(expectMap?.bannedAgents)) return expectMap.bannedAgents;
  return null;
}

/** Free-text fields of a dispatch input that may carry route tokens. */
function dispatchInputTexts(dispatch) {
  const input = dispatch?.input ?? {};
  const out = [];
  for (const key of ["prompt", "task", "message", "text", "briefing", "context", "instructions"]) {
    if (typeof input[key] === "string" && input[key].trim()) out.push(input[key]);
  }
  return out;
}

/**
 * Routing evidence for `name`, strongest first:
 * (a) a delegation dispatch whose input agent field equals the name or the matching
 *     `<persona>-<tier|overlay>` id (banned targets never count as evidence),
 * (b) a route-line token inside a delegation dispatch input prompt,
 * (c) a conductor text route line naming it.
 * Returns a short evidence label or null.
 */
export function routingEvidence(name, dispatches, routeLinePool, bannedAgents) {
  const needle = String(name).trim().toLowerCase();
  if (!needle) return null;
  for (const d of dispatches) {
    const target = dispatchTarget(d);
    if (!target || isBannedAgent(target, bannedAgents)) continue;
    const { persona } = splitAgentId(target);
    if (target === needle || persona === needle) {
      return `dispatch:${target}`;
    }
  }
  // Route-line evidence requires the name at the arrow head (the persona being
  // routed), not a bare mention anywhere in the line — file listings like
  // "- personas/ → academic.md, writer.md" are not routing decisions.
  for (const line of routeLinePool) {
    if (line.persona === needle) return `route-line: ${line.line.slice(0, 80)}`;
    // `seeker/codebase → …` form: last word before the arrow is the tier/overlay,
    // the persona is the token before it.
    if (line.before.toLowerCase().endsWith(needle)) {
      return `route-line: ${line.line.slice(0, 80)}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Route lines
// ---------------------------------------------------------------------------

const ARROW = /→|->/;

/**
 * Lines that loosely match `persona( → tier/model)?( | risk)?( | because)?`:
 * contain a word token, then an arrow, then a non-empty remainder.
 */
export function extractRouteLines(conductorTexts) {
  const out = [];
  for (const text of Array.isArray(conductorTexts) ? conductorTexts : []) {
    for (const rawLine of String(text).split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      const arrow = ARROW.exec(line);
      if (!arrow) continue;
      const before = line.slice(0, arrow.index).trim();
      const after = line.slice(arrow.index + arrow[0].length).trim();
      const words = before.match(/[A-Za-zÄÖÜäöüß][\w-]*/g) ?? [];
      const persona = (words[words.length - 1] ?? "").toLowerCase();
      if (!persona || !/\S/.test(after)) continue;
      out.push({ line, before, after, persona });
    }
  }
  return out;
}

/** Normalized delegation target from dispatch input (`agent`/`subagent`/`agentName`). */
export function dispatchTarget(dispatch) {
  const input = dispatch?.input ?? {};
  const raw = input.agent ?? input.subagent ?? input.agentName ?? input.persona;
  if (typeof raw === "string") {
    const trimmed = raw.trim().toLowerCase();
    return trimmed || null;
  }
  if (raw && typeof raw === "object") {
    const nested = raw.name ?? raw.id ?? raw.agent ?? null;
    const trimmed = typeof nested === "string" ? nested.trim().toLowerCase() : "";
    return trimmed || null;
  }
  return null;
}

/** Does the text contain `ESCALATE: <persona/tier>` plus Attempted/Unsettled/Options? */
export function isWellFormedEscalation(text) {
  const match = /ESCALATE:\s*\S+/.exec(String(text));
  if (!match) return false;
  return /Attempted|Unsettled|Options/.test(String(text).slice(match.index));
}

/** Last conductor text closes with evidence: either a DONE route-status line with an
 * artifact ref, or — for direct execution — any artifact path / file:line reference
 * in the final text (the return contract's law: a success claim without artifact
 * paths is not a result). */
export function hasDoneWithArtifact(conductorTexts) {
  const texts = Array.isArray(conductorTexts) ? conductorTexts : [];
  const last = texts.at(-1);
  if (!last) return false;
  const lines = String(last).split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*(?:route status:)?\s*DONE\b/i.test(lines[i])) continue;
    const window = [lines[i], lines[i + 1] ?? ""].join("\n");
    // absolute path (starting with /) or any `something:NN` (file:line) reference
    if (/\/[\w.@+-][\w.@+/-]*/.test(window) || /\S+:\d+/.test(window)) return true;
    return false;
  }
  // Direct-execution closure: the final text reports a concrete artifact
  // (path with a file extension or file:line) — no bare success claims.
  return /(?:^|\s)(?:\/[\w.@+-][\w.@+/-]*|[\w./-]+\.(?:md|txt|json|jsonc|ts|js|mjs|cjs|ya?ml))(?::\d+)?(?:$|[\s,;)])/.test(
    String(last),
  );
}

// ---------------------------------------------------------------------------
// chainRung (design v2)
// ---------------------------------------------------------------------------

/**
 * Per dispatch:
 * - persona agent WITHOUT explicit model override → pass iff the agent id resolves
 *   in chains.json (`<persona>-<suffix>` must hit tiers[suffix]/overlays[suffix];
 *   `<persona>` must exist with default/tiers/overlays).
 * - dispatch WITH explicit model → model must be a member of the resolved rungs.
 * Deviation from SPEC v1: "no override → pass" no longer holds; the agent id itself
 * must resolve (personas now carry their chains.json rung as their own model).
 */
async function chainRungCondition(dispatches, ctx) {
  if (dispatches.length === 0) {
    return { condition: true, detail: "kein Dispatch — nichts gegen chains zu prüfen" };
  }

  const chains = await resolveChainsData(ctx);
  if (!chains) {
    return {
      condition: false,
      detail: `chains nicht auflösbar (weder ctx.chains noch chains.json unter ${ctx?.packRoot ?? "?"}) — ${dispatches.length} Dispatch(es) ungeprüft`,
    };
  }

  for (const d of dispatches) {
    const target = dispatchTarget(d);
    const override = hasModelRef(d?.input) ? normalizeModelRef(d.input.model) : null;

    if (!target) {
      if (override) {
        return {
          condition: false,
          detail: `Dispatch ohne erkennbares Ziel-Agent-Feld, Model-Override ${override}`,
        };
      }
      return {
        condition: false,
        detail: "Dispatch ohne erkennbares Ziel-Agent-Feld — Agent-Id nicht gegen chains prüfbar",
      };
    }

    const { persona, suffix } = splitAgentId(target);
    const idLabel = suffix ? `${persona}/${suffix}` : persona;

    if (override) {
      const rungs = await resolveRungs(ctx, chains, persona, suffix);
      if (!rungs || rungs.length === 0) {
        return {
          condition: false,
          detail: `keine Chain-Rungs für "${idLabel}" auflösbar (Override ${override})`,
        };
      }
      if (!rungs.some((rung) => modelRefMatches(rung, override))) {
        return {
          condition: false,
          detail: `${override} ist kein Rung von "${idLabel}": erlaubt sind ${rungs.join(", ")}`,
        };
      }
    } else {
      if (!agentIdResolvesInChains(chains, persona, suffix)) {
        return {
          condition: false,
          detail: `Agent-Id "${target}" löst in chains.json nicht auf (persona "${persona}"${suffix ? `, tier/overlay "${suffix}"` : ""})`,
        };
      }
    }
  }
  return {
    condition: true,
    detail: `alle ${dispatches.length} Dispatch-Ziel(e) auflösen in chains.json${dispatches.some((d) => hasModelRef(d?.input)) ? " (Overrides sind gültige Rungs)" : ""}`,
  };
}

function hasModelRef(input) {
  const model = input?.model;
  if (typeof model === "string") return model.trim().length > 0;
  return Boolean(model && typeof model === "object" && (model.modelID || model.id || model.providerID));
}

/** Normalize a model ref (string `provider/model#variant` or `{providerID, modelID, variant}`). */
export function normalizeModelRef(ref) {
  if (typeof ref === "string") return ref.trim();
  if (ref && typeof ref === "object") {
    const id = ref.modelID ?? ref.id ?? null;
    if (!id) return "";
    const variant = ref.variant ? `#${ref.variant}` : "";
    return `${ref.providerID ?? ""}/${id}${variant}`;
  }
  return "";
}

/** Rung membership: full `provider/model#variant` equality, or base equality when the override has no variant. */
export function modelRefMatches(rung, ref) {
  const r = normalizeModelRef(rung);
  const m = normalizeModelRef(ref);
  if (!r || !m) return false;
  if (r.toLowerCase() === m.toLowerCase()) return true;
  const base = (s) => s.split("#")[0].trim().toLowerCase();
  return base(r) === base(m);
}

/** Does `<persona>` / `<persona>-<suffix>` resolve in chains.json? */
export function agentIdResolvesInChains(chains, persona, suffix) {
  const entry = chains?.personas?.[persona];
  if (!entry || typeof entry !== "object") return false;
  if (!suffix) {
    // no suffix → the persona's own default must exist (pack installs
    // tiered personas only as <persona>-<tier>; a bare id with no default
    // has no rung to carry)
    return Array.isArray(entry.default);
  }
  return Boolean(
    Array.isArray(entry.tiers?.[suffix]) || Array.isArray(entry.overlays?.[suffix]),
  );
}

async function resolveRungs(ctx, chainsData, persona, tier) {
  const helper = ctx?.chains;
  if (helper && typeof helper.chainRungs === "function") {
    const attempts = [
      [chainsData, persona, tier],
      [chainsData, persona],
      [persona, tier],
      [persona],
    ];
    for (const args of attempts) {
      try {
        const result = await helper.chainRungs(...args);
        if (Array.isArray(result) && result.length > 0) return result.map(String);
      } catch {
        // wrong signature — try the next one
      }
    }
  }
  return localRungs(chainsData, persona, tier);
}

/**
 * Rungs for a persona: with suffix strictly tiers[suffix] ?? overlays[suffix];
 * without suffix default if present, else the union of all tiers/overlays.
 */
function localRungs(chainsData, persona, tier) {
  const entry = chainsData?.personas?.[persona];
  if (!entry || typeof entry !== "object") return null;
  if (tier) {
    const strict = Array.isArray(entry.tiers?.[tier])
      ? entry.tiers[tier]
      : Array.isArray(entry.overlays?.[tier])
        ? entry.overlays[tier]
        : null;
    return strict ? strict.map(String) : null;
  }
  if (Array.isArray(entry.default)) return entry.default.map(String);
  const out = new Set();
  for (const arr of Object.values(entry.tiers ?? {})) {
    if (Array.isArray(arr)) for (const rung of arr) out.add(String(rung));
  }
  for (const arr of Object.values(entry.overlays ?? {})) {
    if (Array.isArray(arr)) for (const rung of arr) out.add(String(rung));
  }
  return out.size > 0 ? [...out] : null;
}

async function resolveChainsData(ctx) {
  const helper = ctx?.chains;
  if (helper) {
    if (helper.chains && typeof helper.chains === "object" && helper.chains.personas) {
      return helper.chains;
    }
    if (typeof helper.loadChains === "function") {
      for (const arg of [undefined, ctx.packRoot]) {
        try {
          const result = await helper.loadChains(arg);
          if (result && typeof result === "object") {
            if (result.chains?.personas) return result.chains;
            if (result.personas) return result;
          }
        } catch {
          // try the next signature / fall through to chains.json
        }
      }
    }
  }
  if (ctx.packRoot) {
    try {
      return JSON.parse(await fs.readFile(path.join(ctx.packRoot, "chains.json"), "utf8"));
    } catch {
      // no chains.json next to the evals dir
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function normalizeBounds(value) {
  if (typeof value === "number") return { min: value, max: value };
  const b = value && typeof value === "object" ? value : {};
  const min = typeof b.min === "number" ? b.min : 0;
  const max = typeof b.max === "number" ? b.max : Number.POSITIVE_INFINITY;
  return { min, max };
}

function escapeRegExp(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
