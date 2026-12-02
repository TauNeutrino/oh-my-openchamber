#!/usr/bin/env node
// evals/run.mjs — live runner per SPEC §Transport + §Scoring.
//
// Usage:
//   node evals/run.mjs --project <dir> [--suite routing] [--cases id,id2]
//                      [--trials 3] [--judge] [--judge-model p/m[#v]]
//                      [--timeout <seconds>] [--help]
//
// Transport is strictly via `opencode api` CLI calls (execFile), with
// --param 'location[directory]=<project>'. Results land in evals/results/.
// Exit codes: 0 all pass · 1 any failure · 2 incomplete (timeout/error) or usage error.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extractTranscript } from "./lib/transcript.mjs";
import { runChecks } from "./lib/assertions.mjs";
import { judgeCase } from "./lib/judge.mjs";

const execFileP = promisify(execFile);

const evalsDir = path.dirname(fileURLToPath(import.meta.url));
const packRoot = path.dirname(evalsDir);

const POLL_INTERVAL_MS = 2000;
const DEFAULT_CASE_TIMEOUT_MS = 10 * 60 * 1000; // spec: hard timeout per case, 10 min
const API_CALL_TIMEOUT_MS = 60 * 1000;

const USAGE = `Usage: node evals/run.mjs --project <dir> [options]

Options:
  --project <dir>        target project with oh-my-openchamber installed (required)
  --suite <name|path>    suite name under evals/suites/ or a path to a suite file (default: routing)
  --cases <id,id2>       only run these case ids
  --trials <n>           trials per consistency case (default: 1; 3 recommended)
  --judge                run the advisory judge per case (costs extra tokens)
  --judge-model p/m[#v]  judge model (default: opencode-go/glm-5.3-flash#low)
  --timeout <seconds>    hard timeout per case (default: 600)
  --help                 show this help

Exit codes: 0 all pass · 1 any failure · 2 incomplete (timeout/error) or usage error`;

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    project: null,
    suite: "routing",
    cases: null,
    trials: 1,
    judge: false,
    judgeModel: null,
    timeoutMs: DEFAULT_CASE_TIMEOUT_MS,
    help: false,
  };
  const valueFlags = new Set([
    "--project",
    "--suite",
    "--cases",
    "--trials",
    "--judge-model",
    "--timeout",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else if (valueFlags.has(flag)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError(`flag ${flag} braucht einen Wert`);
      }
      i++;
      switch (flag) {
        case "--project": args.project = value; break;
        case "--suite": args.suite = value; break;
        case "--cases": args.cases = value; break;
        case "--trials": {
          const n = Number.parseInt(value, 10);
          if (!Number.isInteger(n) || n < 1) throw new UsageError(`--trials muss eine ganze Zahl ≥ 1 sein: ${value}`);
          args.trials = n;
          break;
        }
        case "--judge-model": args.judgeModel = value; break;
        case "--timeout": {
          const s = Number.parseInt(value, 10);
          if (!Number.isInteger(s) || s < 1) throw new UsageError(`--timeout muss ganze Sekunden ≥ 1 sein: ${value}`);
          args.timeoutMs = s * 1000;
          break;
        }
      }
    } else if (flag === "--judge") {
      args.judge = true;
    } else {
      throw new UsageError(`unbekanntes Argument: ${flag}`);
    }
  }
  return args;
}

class UsageError extends Error {}

// ---------------------------------------------------------------------------
// Transport: strictly via `opencode api` CLI
// ---------------------------------------------------------------------------

async function apiCall(project, method, apiPath, body, { timeoutMs = API_CALL_TIMEOUT_MS } = {}) {
  const args = ["api", method, apiPath];
  if (body !== undefined) args.push("--data", JSON.stringify(body));
  args.push("--param", `location[directory]=${project}`);

  try {
    const { stdout } = await execFileP("opencode", args, {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024 * 1024,
    });
    const trimmed = (stdout ?? "").trim();
    let parsed = null;
    if (trimmed) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = trimmed; // non-JSON body (e.g. plain text)
      }
    }
    return { ok: true, body: parsed };
  } catch (error) {
    return {
      ok: false,
      error,
      stderr: typeof error?.stderr === "string" ? error.stderr : "",
      stdout: typeof error?.stdout === "string" ? error.stdout : "",
      killed: Boolean(error?.killed),
    };
  }
}

function unwrap(body) {
  if (body && typeof body === "object" && "data" in body) return body.data;
  return body;
}

function errText(result) {
  const parts = [result?.error?.message, result?.stderr, result?.stdout].filter(
    (p) => typeof p === "string" && p.trim(),
  );
  return parts.join(" | ").slice(0, 500) || "unbekannter Fehler";
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchMessages(project, sessionId) {
  const messagesResult = await apiCall(
    project,
    "get",
    `/api/session/${sessionId}/message?limit=200`,
  );
  if (!messagesResult.ok) {
    throw new Error(`GET message fehlgeschlagen: ${errText(messagesResult)}`);
  }
  const messages = unwrap(messagesResult.body);
  if (!Array.isArray(messages)) {
    throw new Error(
      `GET message lieferte kein Array: ${JSON.stringify(messagesResult.body)?.slice(0, 300)}`,
    );
  }
  return messages;
}

/**
 * Poll POST /api/experimental/session/{id}/wait every 2s until idle.
 * Returns true when idle, false on hard timeout. Throws on fatal transport errors
 * (e.g. session not found). Nonzero CLI exits are retried until the deadline —
 * the CLI does not expose HTTP status codes, so "busy/conflict" and transient
 * errors look the same.
 */
async function waitIdle(project, sessionId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    const result = await apiCall(
      project,
      "post",
      `/api/experimental/session/${sessionId}/wait`,
      {},
      { timeoutMs: 30 * 1000 },
    );
    if (result.ok) return true; // exit 0 = HTTP 204/200 = idle
    lastError = errText(result);
    if (/404|not found|no such|unknown session/i.test(lastError)) {
      throw new Error(`wait: Session nicht gefunden: ${lastError}`);
    }
    await sleep(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
  }
  process.stderr.write(`wait: Timeout, letzter Fehler: ${lastError}\n`);
  return false;
}

// ---------------------------------------------------------------------------
// Case execution
// ---------------------------------------------------------------------------

async function runCaseOnce(project, casex, opts) {
  const started = Date.now();
  const result = {
    id: casex.id,
    category: casex.category ?? null,
    pass: false,
    checks: [],
  };

  try {
    // 1. create session as conductor.
    // NOTE (deviation from SPEC §Transport, verified against the real OpenAPI of
    // opencode v2.4.2): `session.create` takes the location inside the JSON body
    // ("Defaults to the server's working directory"); `--param 'location[directory]='`
    // is a query parameter only honored by location-scoped routes like /api/agent.
    // We send both — body location is what actually scopes the session.
    const created = await apiCall(project, "post", "/api/session", {
      title: casex.id,
      agent: "conductor",
      location: { directory: project },
    });
    if (!created.ok) throw new Error(`POST /api/session fehlgeschlagen: ${errText(created)}`);
    const sessionId = unwrap(created.body)?.id;
    if (!sessionId) {
      throw new Error(
        `POST /api/session lieferte keine id: ${JSON.stringify(created.body)?.slice(0, 300)}`,
      );
    }
    result.sessionId = sessionId;

    // 2. send prompt (may block until the turn completes — either way is fine)
    const promptResult = await apiCall(
      project,
      "post",
      `/api/session/${sessionId}/prompt`,
      { text: casex.prompt },
      { timeoutMs: opts.timeoutMs + API_CALL_TIMEOUT_MS },
    );
    if (!promptResult.ok && !promptResult.killed) {
      throw new Error(`POST prompt fehlgeschlagen: ${errText(promptResult)}`);
    }
    // A killed (timed-out) prompt call is ambiguous: the message may still be
    // processing. Fall through to wait; the transcript decides.

    // 3. poll until idle, hard timeout per case
    const idle = await waitIdle(project, sessionId, opts.timeoutMs);
    if (!idle) {
      result.timeout = true;
      // Stop the session so a stuck turn stops burning tokens, then grade
      // whatever transcript already exists (diagnostics stay useful; the
      // timeout flag keeps the case in the exit-2 category).
      await apiCall(project, "post", `/api/session/${sessionId}/interrupt`, {}).catch(() => {});
      // The idle event and message persistence take a moment after the
      // interrupt; poll briefly for a usable transcript.
      for (let attempt = 0; attempt < 5; attempt++) {
        await sleep(POLL_INTERVAL_MS);
        try {
          const messages = await fetchMessages(project, sessionId);
          if (messages.some((m) => m?.type === "assistant")) {
            const transcript = extractTranscript(messages);
            result.transcript = transcript;
            result.checks = await runChecks(casex.expect ?? {}, transcript, {
              chains: opts.chains,
              packRoot,
              bannedAgents: opts.bannedAgents,
            });
            break;
          }
        } catch {
          // transcript unavailable after interrupt — diagnostics stay at the wait error
        }
      }
      result.durationMs = Date.now() - started;
      return result;
    }

    // 4. fetch transcript
    let messages = await fetchMessages(project, sessionId);

    // Race guard: right after the prompt the session may not yet be marked busy,
    // so the first `wait` can report a false idle while only the user message
    // exists. Give the first assistant message a short grace budget.
    const graceDeadline = Date.now() + 30 * 1000;
    while (
      !messages.some((m) => m?.type === "assistant") &&
      Date.now() < graceDeadline
    ) {
      await sleep(POLL_INTERVAL_MS);
      await waitIdle(project, sessionId, Math.max(POLL_INTERVAL_MS * 2, graceDeadline - Date.now()));
      messages = await fetchMessages(project, sessionId);
    }

    // Zero assistant messages after wait + grace = the turn never ran
    // (e.g. "Agent not found", failed prompt). Never a passing case with
    // vacuous checks — mark as error (exit-2 category). Cases with assistant
    // messages but no conductor text are unaffected.
    if (!messages.some((m) => m?.type === "assistant")) {
      const preview = messages.length
        ? ` (letzte Message: type=${messages[0]?.type ?? "?"}, ${JSON.stringify(messages[0]).slice(0, 200)})`
        : " (leeres Transkript)";
      throw new Error(`no assistant messages — session never ran${preview}`);
    }
    result.messages = messages;

    // 5. extract + assert
    const transcript = extractTranscript(messages);
    result.transcript = transcript;
    result.checks = await runChecks(casex.expect ?? {}, transcript, {
      chains: opts.chains,
      packRoot,
      bannedAgents: opts.bannedAgents,
    });
    result.pass = result.checks.every((c) => c.pass);
  } catch (error) {
    result.pass = false;
    result.error = String(error?.message ?? error).slice(0, 1000);
  }

  result.durationMs = Date.now() - started;
  return result;
}

// ---------------------------------------------------------------------------
// Suite resolution
// ---------------------------------------------------------------------------

async function resolveSuitePath(suiteArg) {
  const candidates = [];
  if (path.isAbsolute(suiteArg) || suiteArg.includes("/")) candidates.push(suiteArg);
  const base = suiteArg.replace(/\.json$/, "");
  candidates.push(path.join(evalsDir, "suites", `${base}.json`));
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  throw new UsageError(
    `Suite "${suiteArg}" nicht gefunden (probiert: ${candidates.join(", ")})`,
  );
}

async function loadSuite(suiteArg) {
  const suitePath = await resolveSuitePath(suiteArg);
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(suitePath, "utf8"));
  } catch (error) {
    throw new Error(`Suite ${suitePath} nicht parsebar: ${error.message}`);
  }
  if (!Array.isArray(parsed.cases) || parsed.cases.length === 0) {
    throw new Error(`Suite ${suitePath} enthält keine cases`);
  }
  for (const casex of parsed.cases) {
    if (!casex?.id || typeof casex.prompt !== "string") {
      throw new Error(`Suite ${suitePath}: jeder Case braucht id + prompt`);
    }
  }
  return { suitePath, suite: parsed };
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

const ROUTE_CATEGORIES = new Set(["single_route", "multi_route", "imperfect_task"]);
const WEIGHTS = { route: 0.5, abstention: 0.1, contract: 0.4 };

function summarize(caseResults, suite, trialsByBaseId) {
  const total = caseResults.length;
  const passed = caseResults.filter((r) => r.pass).length;
  const incomplete = caseResults.filter((r) => r.timeout || r.error).length;

  const byCategory = {};
  for (const result of caseResults) {
    const key = result.category ?? "unknown";
    byCategory[key] ??= { n: 0, passed: 0 };
    byCategory[key].n++;
    if (result.pass) byCategory[key].passed++;
  }

  // consistencyPassCubed: share of consistency cases (with ≥2 trials) where ALL trials pass
  const consistencyIds = Array.isArray(suite.consistencyCases) ? suite.consistencyCases : [];
  let consistencyConsidered = 0;
  let consistencyAllPass = 0;
  for (const baseId of consistencyIds) {
    const trials = trialsByBaseId.get(baseId) ?? [];
    if (trials.length >= 2) {
      consistencyConsidered++;
      if (trials.every((r) => r.pass)) consistencyAllPass++;
    }
  }
  const consistencyPassCubed = consistencyConsidered === 0 ? 1.0 : consistencyAllPass / consistencyConsidered;

  // weighted groups: single/multi_route + imperfect_task → route, no_route → abstention,
  // contract-focused cases (any contractDone expectation) → contract
  const groups = { route: [], abstention: [], contract: [] };
  for (const result of caseResults) {
    if (ROUTE_CATEGORIES.has(result.category)) groups.route.push(result);
    if (result.category === "no_route") groups.abstention.push(result);
    if (result.expect?.contractDone !== undefined) groups.contract.push(result);
  }
  let weightSum = 0;
  let weightedSum = 0;
  const groupRates = {};
  for (const [group, results] of Object.entries(groups)) {
    if (results.length === 0) continue;
    const rate = results.filter((r) => r.pass).length / results.length;
    groupRates[group] = { n: results.length, rate };
    weightSum += WEIGHTS[group];
    weightedSum += WEIGHTS[group] * rate;
  }
  const weightedComposite = weightSum === 0 ? null : weightedSum / weightSum;

  return {
    counts: { total, passed, failed: total - passed, incomplete },
    byCategory,
    passRate: total === 0 ? null : passed / total,
    consistencyPassCubed,
    weighted: { ...WEIGHTS },
    weightedGroups: groupRates,
    weightedComposite,
  };
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

function formatCheckLine(result) {
  if (result.error) return `ERROR: ${result.error}`;
  if (result.timeout) return "TIMEOUT";
  const failed = result.checks.filter((c) => !c.pass);
  if (result.pass) {
    return `PASS (${result.checks.length} checks)${result.judge ? ` · judge: ${judgeShort(result.judge)}` : ""}`;
  }
  const details = failed.map((c) => `${c.type}: ${c.detail}`).join(" | ");
  return `FAIL (${failed.length}/${result.checks.length}) — ${details}${result.judge ? ` · judge: ${judgeShort(result.judge)}` : ""}`;
}

function judgeShort(judge) {
  const accuracy = judge?.routingAccuracy ?? "?";
  const briefing = judge?.briefingAdequacy ?? "?";
  return `RA ${accuracy}, BA ${briefing}, ${judge?.failureClass ?? "Unknown"}`;
}

function safeFileId(id) {
  return String(id).replace(/[^a-zA-Z0-9_-]+/g, "_");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (!args.project) {
    process.stderr.write(`--project ist erforderlich\n\n${USAGE}\n`);
    return 2;
  }
  const project = path.resolve(args.project);
  try {
    await fs.access(project);
  } catch {
    process.stderr.write(`--project existiert nicht: ${project}\n`);
    return 2;
  }

  let suitePath;
  let suite;
  try {
    ({ suitePath, suite } = await loadSuite(args.suite));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 2;
  }

  // optional chains helper (written by another lane; defensive import)
  let chainsHelper = null;
  try {
    chainsHelper = await import("./lib/chains.mjs");
    process.stderr.write("note: chains helper geladen (evals/lib/chains.mjs)\n");
  } catch (error) {
    process.stderr.write(
      `note: evals/lib/chains.mjs nicht verfügbar (${error.code ?? error.message}) — chainRung fällt auf chains.json zurück\n`,
    );
  }

  // case filter
  const wanted = args.cases
    ? new Set(args.cases.split(",").map((s) => s.trim()).filter(Boolean))
    : null;
  const consistencyIds = new Set(Array.isArray(suite.consistencyCases) ? suite.consistencyCases : []);
  let cases = suite.cases;
  if (wanted) cases = cases.filter((c) => wanted.has(c.id));
  if (cases.length === 0) {
    process.stderr.write("keine passenden Cases (--cases-Filter leer?)\n");
    return 2;
  }

  // results directory
  const suiteName = suite.name ?? path.basename(suitePath, ".json");
  const resultsDir = path.join(evalsDir, "results", safeFileId(suiteName));
  await fs.mkdir(resultsDir, { recursive: true });

  const runStarted = new Date().toISOString();
  const wallStart = Date.now();
  const caseResults = [];
  const trialsByBaseId = new Map();
  let exitCode = 0;

  const opts = {
    timeoutMs: args.timeoutMs,
    chains: chainsHelper,
    bannedAgents: Array.isArray(suite.bannedAgents) ? suite.bannedAgents : null,
  };

  console.log(`Routing-Harness · Projekt ${project}`);
  console.log(`Suite ${suitePath}${wanted ? ` (gefiltert: ${[...wanted].join(", ")})` : ""}`);
  console.log(`Trials für Consistency-Cases: ${args.trials} · Case-Timeout ${Math.round(args.timeoutMs / 1000)}s`);
  console.log("");

  for (const casex of cases) {
    const trials = consistencyIds.has(casex.id) ? args.trials : 1;
    const trialResults = [];

    for (let trial = 0; trial < trials; trial++) {
      const label = trial === 0 ? casex.id : `${casex.id}#t${trial + 1}`;
      process.stdout.write(`▸ ${label} [${casex.category ?? "?"}] … `);
      let result = await runCaseOnce(project, { ...casex, id: label }, opts);

      // Transient environment failures (server saturation → sessions that never
      // started or never went idle) get exactly one fresh retry before they count.
      const transient =
        result.timeout ||
        /no assistant messages/i.test(String(result.error ?? ""));
      if (transient) {
        process.stdout.write("retry (transient) … ");
        const retried = await runCaseOnce(project, { ...casex, id: label }, opts);
        retried.expect = casex.expect ?? {};
        if (!retried.timeout && !retried.error) retried.retriedOnce = true;
        result = retried;
      }
      result.expect = casex.expect ?? {};

      // advisory judge (only with --judge; never affects pass/exit)
      if (args.judge && !result.error && !result.timeout) {
        try {
          result.judge = await judgeCase(casex, result.transcript, {
            judgeModel: args.judgeModel,
            cwd: resultsDir,
          });
        } catch (error) {
          result.judge = {
            model: args.judgeModel ?? null,
            failureClass: "Unknown",
            error: String(error?.message ?? error).slice(0, 500),
          };
        }
      }

      trialResults.push(result);
      caseResults.push(result);
      console.log(formatCheckLine(result));

      // persist per-case transcript + raw messages
      const caseFile = path.join(
        resultsDir,
        `${safeFileId(label)}.case.json`,
      );
      try {
        await fs.writeFile(
          caseFile,
          JSON.stringify(
            {
              id: label,
              baseId: casex.id,
              category: casex.category,
              prompt: casex.prompt,
              expect: casex.expect ?? {},
              sessionId: result.sessionId ?? null,
              pass: result.pass,
              timeout: result.timeout ?? false,
              error: result.error ?? null,
              durationMs: result.durationMs ?? null,
              judge: result.judge ?? null,
              checks: result.checks,
              transcript: result.transcript ?? null,
              messages: result.messages ?? null,
            },
            null,
            2,
          ),
        );
      } catch (error) {
        process.stderr.write(`warn: Fall-Datei ${caseFile} nicht schreibbar: ${error.message}\n`);
      }

      // small breather between trials/cases to keep the server happy
      if (trial < trials - 1) await sleep(POLL_INTERVAL_MS);
    }

    trialsByBaseId.set(casex.id, trialResults);

    if (trialResults.some((r) => r.timeout || r.error)) {
      exitCode = 2;
    } else if (trialResults.some((r) => !r.pass) && exitCode === 0) {
      exitCode = 1;
    }
  }

  const report = {
    project,
    suite: suitePath,
    started: runStarted,
    durationMs: Date.now() - wallStart,
    cases: caseResults,
    summary: summarize(caseResults, suite, trialsByBaseId),
  };
  const reportPath = path.join(resultsDir, "report.json");
  try {
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  } catch (error) {
    process.stderr.write(`warn: report.json nicht schreibbar: ${error.message}\n`);
  }

  const s = report.summary;
  console.log("");
  console.log(
    `Ergebnis: ${s.counts.passed}/${s.counts.total} bestanden` +
      (s.counts.incomplete ? `, ${s.counts.incomplete} unvollständig` : "") +
      ` · passRate ${s.passRate === null ? "?" : (s.passRate * 100).toFixed(0)}%` +
      ` · consistency^k ${s.consistencyPassCubed}` +
      ` · weighted composite ${s.weightedComposite === null ? "?" : s.weightedComposite.toFixed(2)}`,
  );
  console.log(`Report: ${reportPath}`);

  return exitCode;
}

// Only run when executed directly (not when imported).
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`fatal: ${error?.stack ?? error}`);
      process.exit(2);
    });
}
