#!/usr/bin/env node
// Generates dispatchable persona subagent files for oh-my-openchamber.
//
// Reads the installed pack (<projectDir>/.opencode/oh-my-openchamber) and writes
// one OpenCode agent file per dispatchable persona route into
// <projectDir>/.opencode/agents/, data-driven from chains.json:
//
//   - persona with tiers       -> <persona>-<tier>.md      (worker-quick, ...)
//   - persona with overlays    -> <persona>-<overlay>.md   (seeker-codebase, ...)
//   - persona with only default-> <persona>.md             (artist, writer, ...)
//
// The agent model is the first rung of the resolved chain (variant chain if
// present, else the persona default), taken from chains.json at generation time.
//
// Self-managed doctrine: generated agent files are canonical once created — the
// user curates their prompt content and changes their model (via the OpenChamber
// extension UI). This script therefore NEVER overwrites an existing agent file;
// it only creates agent files that are still missing (bootstrap/first install).
//
// Importable (`import { generateAgents } from "./generate-agents.mjs"`) and CLI:
//   node generate-agents.mjs <projectDir>
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Extract the content of a `## <heading>` section from markdown, up to the
 * next `## ` heading or EOF. Returns null (and lets the caller warn) when the
 * heading is not found.
 */
function extractSection(markdown, heading) {
  const lines = markdown.split(/\r?\n/);
  const headingRe = new RegExp(`^## ${escapeRegExp(heading)}\\s*$`);
  const start = lines.findIndex((line) => headingRe.test(line));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) {
      end = i;
      break;
    }
  }
  const body = lines.slice(start, end).join("\n").replace(/\s+$/, "");
  return body.length > 0 ? body : null;
}

/** Derive the agent set from a chains.json personas section (data-driven). */
function deriveAgents(personas) {
  const agents = [];
  for (const [persona, spec] of Object.entries(personas)) {
    if (spec.tiers) {
      for (const tier of Object.keys(spec.tiers)) {
        agents.push({ persona, variant: tier, kind: "tier" });
      }
    } else if (spec.overlays) {
      for (const overlay of Object.keys(spec.overlays)) {
        agents.push({ persona, variant: overlay, kind: "overlay" });
      }
    } else if (spec.default) {
      agents.push({ persona, variant: null, kind: "bare" });
    } else {
      console.warn(`generate-agents: persona "${persona}" has no chain — skipped.`);
    }
  }
  return agents;
}

/**
 * Generate persona agent files for an installed oh-my-openchamber pack.
 * Existing agent files are never overwritten (they are self-managed, curated by
 * the user); only missing agent files are created.
 * Returns `{ created, untouched }` — agent names (without .md) per bucket.
 */
export function generateAgents(projectDir) {
  const packDir = join(resolve(projectDir), ".opencode", "oh-my-openchamber");
  const agentsDir = join(resolve(projectDir), ".opencode", "agents");
  mkdirSync(agentsDir, { recursive: true });

  let chains;
  try {
    chains = JSON.parse(readFileSync(join(packDir, "chains.json"), "utf8"));
  } catch (err) {
    throw new Error(`generate-agents: cannot read ${join(packDir, "chains.json")}: ${err.message}`);
  }
  const packVersion = (() => {
    try {
      const v = JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8")).version;
      return typeof v === "string" && /^\d+\.\d+\.\d+/.test(v) ? v : null;
    } catch { return null; }
  })();
  const personas = chains.personas ?? {};

  let personaFiles;
  try {
    personaFiles = new Set(readdirSync(join(packDir, "personas")).filter((f) => f.endsWith(".md")));
  } catch (err) {
    throw new Error(`generate-agents: cannot read ${join(packDir, "personas")}: ${err.message}`);
  }

  const created = [];
  const untouched = [];
  for (const { persona, variant } of deriveAgents(personas)) {
    const agentId = variant ? `${persona}-${variant}` : persona;
    const personaFile = `${persona}.md`;
    if (!personaFiles.has(personaFile)) {
      console.warn(`generate-agents: missing persona file ${personaFile} — agent "${agentId}" skipped.`);
      continue;
    }

    const agentPath = join(agentsDir, `${agentId}.md`);
    if (existsSync(agentPath)) {
      untouched.push(agentId);
      continue;
    }

    // Resolve the chain: variant chain if given, else the persona default.
    const spec = personas[persona];
    const chain = (variant ? (spec.tiers?.[variant] ?? spec.overlays?.[variant]) : undefined)
      ?? spec.default;
    if (!Array.isArray(chain) || chain.length === 0) {
      console.warn(`generate-agents: no chain for route "${variant ? `${persona}/${variant}` : persona}" — agent "${agentId}" skipped.`);
      continue;
    }
    const model = chain[0];

    const markdown = readFileSync(join(packDir, "personas", personaFile), "utf8");
    const sections = [];

    const directive = extractSection(markdown, "Core Directive");
    if (directive) {
      sections.push(directive);
    } else {
      console.warn(`generate-agents: ${personaFile} has no "## Core Directive" section — section omitted from "${agentId}".`);
    }

    if (variant) {
      const overlay = extractSection(markdown, `Overlay: ${variant}`);
      if (overlay) {
        sections.push(overlay);
      } else {
        console.warn(`generate-agents: ${personaFile} has no "## Overlay: ${variant}" section — section omitted from "${agentId}".`);
      }
    }

    const frontmatter = [
      "---",
      `description: ${persona}${variant ? ` ${variant}` : ""} — oh-my-openchamber persona agent (model from chains.json rung at generation time)`,
      "mode: subagent",
      `model: ${JSON.stringify(model)}`,
      ...(packVersion ? [`pack-version: ${packVersion}`] : []),
      "---",
    ].join("\n");

    const personaTitle = persona.charAt(0).toUpperCase() + persona.slice(1);
    const heading = variant ? `# ${personaTitle} [${variant}]` : `# ${personaTitle}`;
    const footer = [
      "---",
      "",
      "Task-specific briefing — route rationale, skills, and the return contract — is added by the conductor at dispatch time. This file is a thin, dispatchable excerpt of the persona doctrine; the full source remains `.opencode/oh-my-openchamber/personas/" + personaFile + "`.",
    ].join("\n");

    const content = [frontmatter, "", heading, "", sections.join("\n\n"), "", footer, ""].join("\n");

    writeFileSync(agentPath, content, "utf8");
    created.push(agentId);
  }
  return { created, untouched };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("generate-agents.mjs")) {
  const projectDir = process.argv[2];
  if (!projectDir) {
    console.error("Usage: node generate-agents.mjs <projectDir>");
    process.exit(1);
  }
  const { created, untouched } = generateAgents(projectDir);
  console.log(`Persona agents in ${join(resolve(projectDir), ".opencode", "agents")} — created ${created.length}, left untouched ${untouched.length} (existing files are self-managed and never overwritten):`);
  for (const agent of created) console.log(`  + created: ${agent}`);
  for (const agent of untouched) console.log(`  = preserved: ${agent}`);
}
