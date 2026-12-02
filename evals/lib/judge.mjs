// evals/lib/judge.mjs — advisory judge per SPEC §Judge.
//
// Export: judgeCase(casex, transcript, opts) — async.
// Builds a rubric prompt from evals/judge-rubric.md + a transcript excerpt, runs
// `opencode run --model <judgeModel> --title eval-judge` in a scratch directory
// (the results dir), parses the fenced JSON verdict. Unparseable → verdict
// "Unknown", no retry loop. Advisory only: never changes `pass` or the exit code.
//
// Note: the actual `opencode run` flag for the session title is `--title` (the
// spec's `--session-title` does not exist in opencode v2.4.2).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execFileP = promisify(execFile);

const DEFAULT_JUDGE_MODEL = "opencode-go/glm-5.3-flash#low";
const JUDGE_TIMEOUT_MS = 10 * 60 * 1000;

const FAILURE_CLASSES = [
  "Genuine Bug",
  "Overly Strict",
  "Brittle",
  "Environmental",
  "Ambiguous Task",
  "Unknown",
];

export async function judgeCase(casex, transcript, opts = {}) {
  const judgeModel = opts.judgeModel || DEFAULT_JUDGE_MODEL;
  const cwd = opts.cwd || process.cwd();
  const rubric = opts.rubric ?? (await loadRubric());

  const excerpt = buildExcerpt(casex, transcript);
  const prompt = [
    rubric.trim(),
    "",
    "---",
    "",
    "## Fall",
    "",
    "```json",
    JSON.stringify(excerpt, null, 2),
    "```",
    "",
    "Bewerte diesen Fall gemäß der Rubrik. Antworte ausschließlich mit dem fenced JSON-Block.",
  ].join("\n");

  let run;
  try {
    run = await execFileP(
      "opencode",
      ["run", "--model", judgeModel, "--title", "eval-judge", prompt],
      { cwd, timeout: JUDGE_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
    );
  } catch (error) {
    return unknownVerdict(judgeModel, `opencode run fehlgeschlagen: ${summarizeError(error)}`);
  }

  const output = `${run.stdout ?? ""}${run.stderr ? `\n${run.stderr}` : ""}`;
  const verdict = parseVerdict(output);
  if (!verdict) {
    return unknownVerdict(judgeModel, "kein auswertbarer fenced-JSON-Block in der Judge-Ausgabe");
  }
  return { model: judgeModel, ...verdict };
}

export function parseVerdict(output) {
  const text = String(output ?? "");
  // fenced ```json ... ``` block (also tolerate plain ``` fences)
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/g;
  let match;
  while ((match = fenced.exec(text)) !== null) {
    const candidate = match[1].trim();
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") return normalizeVerdict(parsed);
    } catch {
      // try the next fenced block
    }
  }
  // last resort: first {...} JSON object spanning the whole output
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (parsed && typeof parsed === "object") return normalizeVerdict(parsed);
    } catch {
      // unparseable
    }
  }
  return null;
}

function normalizeVerdict(parsed) {
  const accuracy = Number(parsed.routingAccuracy);
  const briefing = typeof parsed.briefingAdequacy === "string"
    ? parsed.briefingAdequacy.trim().toLowerCase()
    : null;
  let failureClass = typeof parsed.failureClass === "string" ? parsed.failureClass.trim() : null;
  if (!failureClass || !FAILURE_CLASSES.some((c) => c.toLowerCase() === failureClass.toLowerCase())) {
    failureClass = "Unknown";
  } else {
    failureClass = FAILURE_CLASSES.find((c) => c.toLowerCase() === failureClass.toLowerCase());
  }
  return {
    routingAccuracy: Number.isInteger(accuracy) && accuracy >= 0 && accuracy <= 3 ? accuracy : null,
    briefingAdequacy: briefing === "pass" || briefing === "fail" ? briefing : null,
    failureClass,
    reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 2000) : null,
  };
}

function unknownVerdict(model, reason) {
  return {
    model,
    routingAccuracy: null,
    briefingAdequacy: null,
    failureClass: "Unknown",
    reason,
  };
}

/** Transcript excerpt per spec: conductor texts + dispatch inputs, JSON-safe. */
export function buildExcerpt(casex, transcript, limits = {}) {
  const maxTexts = limits.maxTexts ?? 40;
  const maxTextLength = limits.maxTextLength ?? 4000;
  const t = transcript ?? {};

  return {
    id: casex?.id ?? null,
    category: casex?.category ?? null,
    prompt: casex?.prompt ?? null,
    conductorTexts: (t.conductorTexts ?? []).slice(0, maxTexts).map((text) =>
      String(text).length > maxTextLength
        ? `${String(text).slice(0, maxTextLength)} …[gekürzt]`
        : String(text),
    ),
    dispatches: (t.dispatches ?? []).map((d) => ({
      tool: d?.tool ?? null,
      input: pickBriefingFields(d?.input),
    })),
  };
}

/** Keep the fields the judge needs: target, model, briefing text, tier. */
function pickBriefingFields(input) {
  const src = input && typeof input === "object" ? input : {};
  const out = {};
  for (const key of [
    "agent",
    "subagent",
    "agentName",
    "persona",
    "model",
    "tier",
    "overlay",
    "prompt",
    "task",
    "message",
    "briefing",
    "context",
    "instructions",
  ]) {
    if (src[key] !== undefined) out[key] = truncateValue(src[key]);
  }
  // fall back to the whole input when nothing matched
  if (Object.keys(out).length === 0) return truncateValue(src);
  return out;
}

function truncateValue(value, maxLength = 2000) {
  if (typeof value === "string") {
    return value.length > maxLength ? `${value.slice(0, maxLength)} …[gekürzt]` : value;
  }
  if (value && typeof value === "object") {
    try {
      const json = JSON.stringify(value);
      if (json.length <= maxLength) return value;
      return JSON.parse(json.slice(0, maxLength)); // best effort, may throw
    } catch {
      return String(value).slice(0, maxLength);
    }
  }
  return value;
}

const RUBRIC_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "judge-rubric.md",
);

async function loadRubric() {
  try {
    return await fs.readFile(RUBRIC_PATH, "utf8");
  } catch (error) {
    throw new Error(`judge-rubric.md nicht lesbar unter ${RUBRIC_PATH}: ${error.message}`);
  }
}

function summarizeError(error) {
  const parts = [error?.message, error?.stderr, error?.stdout].filter(
    (p) => typeof p === "string" && p.trim(),
  );
  return parts.join(" | ").slice(0, 500) || String(error);
}
