// evals/lib/transcript.mjs — transcript extraction per SPEC §Transport.
//
// Input: the message list from `GET /api/session/{id}/message?limit=200`
// (response body `{data: [...]}`, already unwrapped by the caller).
// Real message shape (verified against opencode v2.4.2):
//   { id, type: "assistant"|"user", agent: "<agent name>", model: {id, providerID, variant},
//     content: [ {type:"text", text} | {type:"reasoning",...} | {type:"tool", name, state:{status,input,...}} ],
//     cost, tokens, ... }

/**
 * Extract the routing-harness transcript from raw session messages.
 * @param {Array<object>} messages raw message objects
 * @returns {{
 *   conductorTexts: string[],
 *   dispatches: Array<{tool: string, input: object, model: object|null}>,
 *   models: Array<{providerID: string|null, modelID: string|null, variant: string|null}>,
 *   agentInvocations: Array<{agent: string|null, model: object|null, toolNames: (string|null)[]}>,
 *   cost: number,
 * }}
 */
export function extractTranscript(messages) {
  const transcript = {
    conductorTexts: [],
    dispatches: [],
    models: [],
    agentInvocations: [],
    cost: 0,
  };

  const seenModels = new Set();
  const list = Array.isArray(messages) ? messages : [];

  for (const message of list) {
    if (!message || typeof message !== "object") continue;
    if (message.type !== "assistant") continue;

    const rawModel = message.model ?? null;
    const model = rawModel
      ? {
          providerID: rawModel.providerID ?? null,
          modelID: rawModel.id ?? rawModel.modelID ?? null,
          variant: rawModel.variant ?? null,
        }
      : null;
    const modelKey = model ? `${model.providerID}/${model.modelID}#${model.variant ?? ""}` : null;
    if (model && modelKey && !seenModels.has(modelKey)) {
      seenModels.add(modelKey);
      transcript.models.push(model);
    }

    const parts = Array.isArray(message.content) ? message.content : [];
    const toolNames = [];
    const textParts = [];

    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      if (part.type === "text" && typeof part.text === "string") {
        textParts.push(part.text);
      } else if (part.type === "tool") {
        toolNames.push(part.name ?? null);
        // Dispatches = completed delegation tool calls (`subagent`, `task`).
        // Other tools (read/glob/…) are not dispatches — dispatchCount & co.
        // are delegation-oriented, counting every tool would break them.
        if (isDelegationTool(part.name) && part.state?.status === "completed") {
          transcript.dispatches.push({
            tool: part.name,
            input: isPlainObject(part.state.input) ? part.state.input : {},
            model,
          });
        }
      }
      // `reasoning` parts are ignored.
    }

    if (message.agent === "conductor" && textParts.length > 0) {
      transcript.conductorTexts.push(textParts.join("\n"));
    }

    transcript.agentInvocations.push({
      agent: message.agent ?? null,
      model,
      toolNames,
    });

    const cost = Number(message.cost ?? message.metadata?.cost ?? 0);
    if (Number.isFinite(cost)) transcript.cost += cost;
  }

  return transcript;
}

/** Delegation tool names per SPEC: anything named `subagent` or `task`. */
export function isDelegationTool(name) {
  return name === "subagent" || name === "task";
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
