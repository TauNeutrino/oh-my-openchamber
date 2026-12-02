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
cpSync(join(src, "generate-agents.mjs"), join(packDst, "generate-agents.mjs"));
// chains.json is per-project configuration (the models this project actually has).
// Updates must never clobber it; ship the repo default only on first install.
if (existsSync(join(packDst, "chains.json"))) {
  console.log("Preserved existing chains.json (project configuration; update it via the model-chains skill or edit it directly).");
} else {
  cpSync(join(src, "chains.json"), join(packDst, "chains.json"));
}
cpSync(join(src, "skills", "model-chains"), join(target, ".opencode", "skills", "model-chains"), { recursive: true });
cpSync(join(src, "conductor.md"), join(agentsDst, "conductor.md"));

// Pin the installed conductor to its chains.json rung. Without a `model:` in
// frontmatter the session falls back to the account's default/recents model —
// a random free-tier model that does not carry the doctrine. The conductor is a
// behavior-critical chain and must run on its first rung.
try {
  const chains = JSON.parse(readFileSync(join(packDst, "chains.json"), "utf8"));
  const rung = Array.isArray(chains.conductor) ? chains.conductor[0] : null;
  if (typeof rung === "string" && /^[\w.-]+\/[\w.-]+(#\w+)?$/.test(rung)) {
    const conductorPath = join(agentsDst, "conductor.md");
    let md = readFileSync(conductorPath, "utf8");
    const headEnd = md.indexOf("\n---", 4);
    const head = md.slice(0, headEnd < 0 ? undefined : headEnd);
    if (/^model:\s*\S/m.test(head)) {
      md = md.replace(/^model:\s*\S.*$/m, `model: ${rung}`);
    } else {
      md = md.replace(/^---\n/, `---\nmodel: ${rung}\n`);
    }
    writeFileSync(conductorPath, md);
    console.log(`Conductor model pinned to chains rung: ${rung}`);
  }
} catch {
  // chains.json missing/unparsable in a partially installed project: leave unpinned
}

const generatedAgents = generateAgents(target);

console.log(`\nInstalled into ${join(target, ".opencode")}`);
console.log("Pack resources: .opencode/oh-my-openchamber/");
console.log("Selectable agent: .opencode/agents/conductor.md");
console.log("Generated persona agents: .opencode/agents/");
for (const agent of generatedAgents) console.log(`  - ${agent}`);
console.log('Start a session with the "conductor" agent, then "make this session a Lead".');
