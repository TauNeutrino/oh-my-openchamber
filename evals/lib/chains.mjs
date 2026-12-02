// chains.json loader + resolution helpers for the routing harness.
// Plain ESM, zero dependencies, Node >= 20. Used by precheck.mjs and run.mjs.

import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Load and parse <repoRoot>/chains.json. Throws on missing file, unparsable
 * JSON or a non-object top level; callers are expected to catch.
 */
export function loadChains(repoRoot) {
  const file = path.join(repoRoot, 'chains.json');
  const raw = readFileSync(file, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`chains.json is not valid JSON: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('chains.json: top level must be an object');
  }
  return parsed;
}

/** Persona names defined in chains.json, in file order. */
export function listPersonas(chains) {
  const p = chains && chains.personas;
  return p && typeof p === 'object' && !Array.isArray(p) ? Object.keys(p) : [];
}

/** True for a "provider/model(#variant)?" string. */
export function isModelRef(str) {
  return typeof str === 'string' && /^[\w.-]+\/[\w.-]+(#\w+)?$/.test(str);
}

/**
 * Chain rungs for a persona as "provider/model(#variant)?" strings.
 * - tier given: that tier's (or overlay's) rungs, else [].
 * - no tier: the persona's default, else all tiers + overlays flattened.
 * Unknown persona → []. Invalid refs are filtered out.
 */
export function chainRungs(chains, persona, tier) {
  const entry = chains && chains.personas && chains.personas[persona];
  if (!entry || typeof entry !== 'object') return [];
  if (tier !== undefined && tier !== null && tier !== '') {
    for (const group of [entry.tiers, entry.overlays]) {
      if (group && Array.isArray(group[tier])) return group[tier].filter(isModelRef);
    }
    return [];
  }
  if (Array.isArray(entry.default)) return entry.default.filter(isModelRef);
  const rungs = [];
  for (const group of [entry.tiers, entry.overlays]) {
    if (group && typeof group === 'object' && !Array.isArray(group)) {
      for (const key of Object.keys(group)) {
        if (Array.isArray(group[key])) rungs.push(...group[key]);
      }
    }
  }
  return rungs.filter(isModelRef);
}
