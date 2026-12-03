#!/usr/bin/env node
// Builds pack-manifest.json for an oh-my-openchamber release.
// Lists every file the oMoC Pack Manager extension needs for /activate and
// /update-pack, with a sha256 per file. Output: single JSON document on stdout.
//
// The manifest is the runtime contract for the extension's release-pull:
// fetch this file from the GitHub release asset, then fetch each listed path
// from raw.githubusercontent.com at the release tag.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = process.cwd();
const packJson = JSON.parse(readFileSync(join(root, "pack.json"), "utf8"));

const paths = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else paths.push(relative(root, full).split(sep).join("/"));
  }
};

// The distribution set — exactly what install/activate/update apply.
// Everything else (docs/, evals/, install.mjs, workflows, ...) is dev-only.
for (const p of ["personas", "protocols", "templates", "skills"]) walk(join(root, p));
for (const p of [
  "routes.md",
  "chains.json",
  "generate-agents.mjs",
  "conductor.md",
  "pack.json",
  "agents-digest.json",
]) paths.push(p);
paths.sort();

const files = paths.map((path) => ({
  path,
  sha256: createHash("sha256").update(readFileSync(join(root, path))).digest("hex"),
}));

process.stdout.write(
  JSON.stringify(
    { name: packJson.name, version: packJson.version, files },
    null,
    2,
  ) + "\n",
);
