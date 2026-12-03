#!/usr/bin/env node
// oh-my-openchamber installer (v2) — cross-platform (Windows, Linux, macOS).
// Needs only Node.js: `node install.mjs [target-dir]`  (default: current directory)
// Or let an LLM agent install it — see README.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateAgents } from "./generate-agents.mjs";

const src = join(fileURLToPath(new URL(".", import.meta.url)));
const target = resolve(process.argv[2] ?? process.cwd());
const packDst = join(target, ".opencode", "oh-my-openchamber");
const agentsDst = join(target, ".opencode", "agents");
mkdirSync(packDst, { recursive: true });
mkdirSync(agentsDst, { recursive: true });

cpSync(join(src, "personas"), join(packDst, "personas"), { recursive: true });
cpSync(join(src, "protocols"), join(packDst, "protocols"), { recursive: true });
cpSync(join(src, "templates"), join(packDst, "templates"), { recursive: true });
cpSync(join(src, "routes.md"), join(packDst, "routes.md"));
cpSync(join(src, "agents-digest.json"), join(packDst, "agents-digest.json"));
cpSync(join(src, "generate-agents.mjs"), join(packDst, "generate-agents.mjs"));
cpSync(join(src, "pack.json"), join(packDst, "pack.json"));
// chains.json is per-project configuration (the models this project actually has).
// Updates must never clobber it; ship the repo default only on first install.
if (existsSync(join(packDst, "chains.json"))) {
  console.log("Preserved existing chains.json (project configuration; update it via the model-chains skill or edit it directly).");
} else {
  cpSync(join(src, "chains.json"), join(packDst, "chains.json"));
}
cpSync(join(src, "skills", "model-chains"), join(target, ".opencode", "skills", "model-chains"), { recursive: true });
cpSync(join(src, "skills", "codegraph"), join(target, ".opencode", "skills", "codegraph"), { recursive: true });

const packVersion = (() => {
  try {
    const v = JSON.parse(readFileSync(join(packDst, "pack.json"), "utf8")).version;
    return typeof v === "string" && /^\d+\.\d+\.\d+/.test(v) ? v : null;
  } catch { return null; }
})();

// conductor.md is a self-managed agent file: the user curates its prompt content
// and model (via the OpenChamber extension UI). Copy it only on first install —
// never overwrite an existing one. When creating it fresh, pin its model to the
// chains.json rung so it does not fall back to a random default model.
const conductorDst = join(agentsDst, "conductor.md");
if (existsSync(conductorDst)) {
  console.log("Preserved existing conductor.md (self-managed agent file)");
} else {
  cpSync(join(src, "conductor.md"), conductorDst);
  try {
    let md = readFileSync(conductorDst, "utf8");
    if (packVersion) md = md.replace(/^---\n/, `---\npack-version: ${packVersion}\n`);
    const chains = JSON.parse(readFileSync(join(packDst, "chains.json"), "utf8"));
    const rung = Array.isArray(chains.conductor) ? chains.conductor[0] : null;
    if (typeof rung === "string" && /^[\w.-]+\/[\w.-]+(#\w+)?$/.test(rung)) {
      const headEnd = md.indexOf("\n---", 4);
      const head = md.slice(0, headEnd < 0 ? undefined : headEnd);
      if (/^model:\s*\S/m.test(head)) {
        md = md.replace(/^model:\s*\S.*$/m, `model: ${rung}`);
      } else {
        md = md.replace(/^---\n/, `---\nmodel: ${rung}\n`);
      }
      writeFileSync(conductorDst, md);
      console.log(`Created conductor.md with model pinned to chains rung: ${rung}`);
    } else if (packVersion) {
      writeFileSync(conductorDst, md);
    }
  } catch {
    // chains.json missing/unparsable in a partially installed project: leave unpinned
  }
}

// Persona agents are self-managed too: generate-agents.mjs creates only missing
// agent files and never overwrites existing (curated) ones.
const { created, untouched } = generateAgents(target);

console.log(`\nInstalled into ${join(target, ".opencode")}`);
console.log("Pack resources: .opencode/oh-my-openchamber/");
console.log("Selectable agent: .opencode/agents/conductor.md");
if (created.length > 0) {
  console.log(`Created persona agents (${created.length}): .opencode/agents/`);
  for (const agent of created) console.log(`  + ${agent}`);
}
if (untouched.length > 0) {
  console.log(`Preserved existing persona agents (${untouched.length}, self-managed — models via the OpenChamber extension UI):`);
  for (const agent of untouched) console.log(`  = ${agent}`);
}
console.log('Start a session with the "conductor" agent, then "make this session a Lead".');
