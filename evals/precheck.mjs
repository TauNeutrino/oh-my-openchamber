#!/usr/bin/env node
// Offline precheck for the oh-my-openchamber routing harness.
// No model calls, no network. Zero dependencies, Node >= 20.
//
// Usage: node evals/precheck.mjs [--root <repo>]
// Default root: parent of evals/ (the repo root).
//
// Prints one line per finding: "ERROR <n>: ...", "WARN <n>: ...", "OK ...".
// Exit 0 if no errors (warnings allowed), 1 if any error.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadChains, listPersonas, isModelRef } from './lib/chains.mjs';
import { computeAgentDigests } from '../generate-agents.mjs';

const AREA_CHAINS = 'chains.json';
const AREA_ROUTES = 'routes.md';
const AREA_CONTRACT = 'templates/return-contract.md';
const AREA_CONDUCTOR = 'conductor.md';
const AREA_DIGEST = 'agents-digest.json';

const err = (msg) => ({ level: 'ERROR', msg });
const warn = (msg) => ({ level: 'WARN', msg });
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function defaultRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

function parseArgs(argv) {
  const args = { root: defaultRoot() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') args.root = argv[++i] ?? '';
    else if (argv[i].startsWith('--root=')) args.root = argv[i].slice('--root='.length);
  }
  return args;
}

// ---------------------------------------------------------------------------
// Rule 1 — chains.json
// ---------------------------------------------------------------------------

/** Yields [label, chainArray] for every chain array of a persona entry. */
function* chainArrays(entry) {
  if (Array.isArray(entry?.default)) yield ['default', entry.default];
  for (const group of ['tiers', 'overlays']) {
    const g = entry?.[group];
    if (isObject(g)) {
      for (const key of Object.keys(g)) {
        if (Array.isArray(g[key])) yield [`${group}.${key}`, g[key]];
      }
    }
  }
}

function checkChains(root) {
  const findings = [];
  let chains = null;
  let personas = [];

  const file = path.join(root, 'chains.json');
  if (!existsSync(file)) {
    findings.push(err('chains.json not found'));
    return { chains, personas, findings };
  }
  try {
    chains = loadChains(root);
  } catch (e) {
    findings.push(err(`chains.json is not parseable: ${e.message}`));
    return { chains, personas, findings };
  }

  personas = listPersonas(chains);

  // Every model ref in the file must match provider/model(#variant)?
  const refGroups = [];
  if (Array.isArray(chains.conductor)) refGroups.push(['conductor', chains.conductor]);
  for (const name of personas) {
    const entry = chains.personas[name];
    for (const [, arr] of chainArrays(entry)) refGroups.push([`personas.${name}`, arr]);
  }
  for (const [where, arr] of refGroups) {
    for (const ref of arr) {
      if (!isModelRef(ref)) findings.push(err(`invalid model ref "${ref}" in ${where}`));
    }
  }

  for (const name of personas) {
    const entry = chains.personas[name];
    if (!existsSync(path.join(root, 'personas', `${name}.md`))) {
      findings.push(err(`persona "${name}" has no personas/${name}.md`));
    }
    if (!Array.isArray(entry.default) && !isObject(entry.tiers) && !isObject(entry.overlays)) {
      findings.push(err(`persona "${name}" has neither default, tiers nor overlays`));
    }
    // _doc: behavior-critical chains stay family-pure → mixing families is a WARN.
    for (const [label, arr] of chainArrays(entry)) {
      const families = [...new Set(arr.filter(isModelRef).map((r) => r.split('/')[0]))];
      if (families.length > 1) {
        findings.push(warn(`persona "${name}" ${label} mixes provider families: ${families.join(', ')}`));
      }
    }
  }

  return { chains, personas, findings };
}

// ---------------------------------------------------------------------------
// Rule 2 — routes.md
// ---------------------------------------------------------------------------

function personaFiles(root) {
  try {
    return new Set(readdirSync(path.join(root, 'personas')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)));
  } catch {
    return new Set();
  }
}

function escalateTargetOk(target, routePersona, routeSet, files, chains) {
  if (target.includes('/')) {
    if (routeSet.has(target)) return true;
    const slash = target.indexOf('/');
    const persona = target.slice(0, slash);
    const tier = target.slice(slash + 1);
    if (!files.has(persona)) return false;
    if (!chains) return true; // chains.json already flagged by rule 1; cannot verify tier
    const entry = chains.personas && chains.personas[persona];
    return !!(entry && ((entry.tiers && entry.tiers[tier]) || (entry.overlays && entry.overlays[tier])));
  }
  if (files.has(target)) return true; // persona
  if (routeSet.has(target)) return true; // another route
  if (routePersona && routeSet.has(`${routePersona}/${target}`)) return true; // tier of same persona
  return false;
}

function checkRoutes(root, chains) {
  const findings = [];
  const file = path.join(root, 'routes.md');
  if (!existsSync(file)) {
    findings.push(err('routes.md not found'));
    return { findings, routes: 0 };
  }

  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const routeSet = new Set();
  const sections = [];
  let cur = null;
  for (const line of lines) {
    const header = /^##\s+(.+?)\s*$/.exec(line);
    if (header) {
      cur = { route: header[1], body: [] };
      routeSet.add(header[1]);
      sections.push(cur);
      continue;
    }
    if (cur) cur.body.push(line);
  }

  const files = personaFiles(root);

  for (const section of sections) {
    const slash = section.route.indexOf('/');
    const persona = slash === -1 ? section.route : section.route.slice(0, slash);
    const tier = slash === -1 ? null : section.route.slice(slash + 1);

    if (!files.has(persona)) {
      findings.push(err(`route "${section.route}": no persona file personas/${persona}.md`));
    }
    if (tier !== null && chains) {
      const entry = chains.personas && chains.personas[persona];
      const known = entry && ((entry.tiers && entry.tiers[tier]) || (entry.overlays && entry.overlays[tier]));
      if (!known) {
        findings.push(err(`route "${section.route}": "${tier}" is neither a tier nor an overlay of persona "${persona}" in chains.json`));
      }
    }

    const body = section.body.join('\n');
    for (const field of ['here_when', 'not_here_when', 'escalate_to']) {
      if (!body.includes(field)) findings.push(err(`route "${section.route}": missing ${field}`));
    }

    const escalateLine = section.body.find((l) => l.includes('escalate_to'));
    if (escalateLine) {
      const m = /escalate_to\**:\s*(.*)$/.exec(escalateLine);
      const value = (m ? m[1] : '').replace(/^\*+\s*/, '').trim();
      if (value && !/^none\b/i.test(value.trim())) {
        for (const quoted of value.match(/`([^`]+)`/g) ?? []) {
          const target = quoted.slice(1, -1);
          if (!escalateTargetOk(target, persona, routeSet, files, chains)) {
            findings.push(err(`route "${section.route}": escalate_to target "${target}" does not resolve to a route or persona`));
          }
        }
      }
    }
  }

  return { findings, routes: sections.length };
}

// ---------------------------------------------------------------------------
// Rule 3 — templates/return-contract.md
// ---------------------------------------------------------------------------

function checkContract(root) {
  const findings = [];
  const file = path.join(root, 'templates', 'return-contract.md');
  if (!existsSync(file)) {
    findings.push(err('templates/return-contract.md not found'));
    return findings;
  }
  const text = readFileSync(file, 'utf8');
  for (const field of ['Result', 'Verdict', 'Evidence', 'Assumptions', 'Route status']) {
    if (!text.includes(field)) findings.push(err(`return contract: missing field "${field}"`));
  }
  for (const token of ['DONE', 'ESCALATE', 'BLOCKED']) {
    if (!new RegExp(`\\b${token}\\b`).test(text)) {
      findings.push(err(`return contract: missing rule line for "${token}"`));
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Rule 4 — conductor.md
// ---------------------------------------------------------------------------

/** Parses the `permissions` YAML list from frontmatter text. */
function parsePermissions(frontmatter) {
  const lines = frontmatter.split(/\r?\n/);
  const idx = lines.findIndex((l) => /^permissions:\s*$/.test(l));
  if (idx === -1) return { error: 'frontmatter has no "permissions:" list' };

  const items = [];
  let cur = null;
  for (const line of lines.slice(idx + 1)) {
    if (!/^\s/.test(line)) break; // next top-level key ends the list
    const item = /^\s*-\s*(.*)$/.exec(line);
    if (item) {
      cur = {};
      items.push(cur);
      const kv = /^([\w-]+):\s*(.*)$/.exec(item[1]);
      if (kv) cur[kv[1]] = kv[2].trim();
      continue;
    }
    const kv = /^\s+([\w-]+):\s*(.*)$/.exec(line);
    if (kv && cur) cur[kv[1]] = kv[2].trim();
  }
  if (items.length === 0) return { error: '"permissions:" is present but has no list items' };

  const bad = [];
  for (let i = 0; i < items.length; i++) {
    const missing = ['action', 'resource', 'effect'].filter((k) => !items[i][k]);
    if (missing.length) bad.push(`#${i + 1} missing ${missing.join('/')}`);
  }
  if (bad.length) return { error: `permissions entries malformed: ${bad.join('; ')}` };
  return { items };
}

function checkConductor(root) {
  const findings = [];
  const file = path.join(root, 'conductor.md');
  if (!existsSync(file)) {
    findings.push(err('conductor.md not found'));
    return findings;
  }
  const text = readFileSync(file, 'utf8');

  // Frontmatter: permissions as a YAML list of {action, resource, effect}.
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!fm) {
    findings.push(err('conductor.md: no frontmatter block'));
  } else {
    const perms = parsePermissions(fm[1]);
    if (perms.error) findings.push(err(`conductor.md: ${perms.error}`));
  }

  // References to pack files must resolve under the repo root.
  const prefix = '.opencode/oh-my-openchamber/';
  const refRe = /\.opencode\/oh-my-openchamber\/[\w./-]+/g;
  const seen = new Set();
  for (const raw of text.match(refRe) ?? []) {
    const ref = raw.replace(/[./]+$/, '');
    if (seen.has(ref)) continue;
    seen.add(ref);
    const rel = ref.slice(prefix.length);
    if (!existsSync(path.join(root, rel))) {
      findings.push(err(`conductor.md: reference "${ref}" does not resolve under the repo root (expected ${rel})`));
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Rule 5 — agents-digest.json (per-agent doctrine staleness contract)
// ---------------------------------------------------------------------------

function checkDigest(root) {
  const file = path.join(root, 'agents-digest.json');
  if (!existsSync(file)) {
    return [err('agents-digest.json not found — regenerate: node generate-agents.mjs --digest . > agents-digest.json')];
  }
  let expected;
  try {
    expected = computeAgentDigests(root);
  } catch (e) {
    return [err(`agents-digest.json: cannot recompute digests: ${e.message}`)];
  }
  let actual;
  try {
    actual = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return [err(`agents-digest.json is not parseable JSON: ${e.message}`)];
  }
  const changed = Object.keys(expected.agents).filter((id) => actual.agents?.[id] !== expected.agents[id]);
  const extra = Object.keys(actual.agents ?? {}).filter((id) => !(id in expected.agents));
  if (changed.length || extra.length) {
    const sample = [...changed, ...extra].slice(0, 4).join(', ');
    return [err(`agents-digest.json out of date (${changed.length + extra.length} agent(s): ${sample}) — regenerate: node generate-agents.mjs --digest . > agents-digest.json`)];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function run() {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    console.log('ERROR 1: --root does not point at an existing directory');
    process.exitCode = 1;
    return;
  }

  const chains = checkChains(root);
  const routes = checkRoutes(root, chains.chains);
  const contract = checkContract(root);
  const conductor = checkConductor(root);
  const digest = checkDigest(root);

  const areas = [
    [AREA_CHAINS, chains.findings, `${chains.personas.length} personas`],
    [AREA_ROUTES, routes.findings, `${routes.routes} routes`],
    [AREA_CONTRACT, contract, ''],
    [AREA_CONDUCTOR, conductor, ''],
    [AREA_DIGEST, digest, ''],
  ];

  let n = 0;
  for (const [, list] of areas) {
    for (const { level, msg } of list) {
      n += 1;
      console.log(`${level} ${n}: ${msg}`);
    }
  }
  for (const [area, list, detail] of areas) {
    if (list.length === 0) console.log(`OK ${area}${detail ? ` (${detail})` : ''}`);
  }

  const errors = (chains.findings.length + routes.findings.length + contract.length + conductor.length + digest.length) -
    areas.reduce((acc, [, list]) => acc + list.filter((f) => f.level === 'WARN').length, 0);
  const warnings = areas.reduce((acc, [, list]) => acc + list.filter((f) => f.level === 'WARN').length, 0);

  if (errors === 0) {
    console.log(`OK precheck passed${warnings ? ` (${warnings} warning${warnings === 1 ? '' : 's'})` : ' cleanly'}`);
    process.exitCode = 0;
  } else {
    console.log(`FAIL precheck: ${errors} error(s), ${warnings} warning(s)`);
    process.exitCode = 1;
  }
}

try {
  run();
} catch (e) {
  console.error(`ERROR 1: precheck crashed: ${(e && e.stack) || e}`);
  process.exitCode = 1;
}
