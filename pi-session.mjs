const TOKEN_FIELDS = ["input", "output", "cacheRead", "cacheWrite"];

function parseRecord(line, index) {
  try {
    const entry = JSON.parse(line);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error();
    return entry;
  } catch {
    throw new Error("Invalid Pi JSON object on line " + (index + 1) + ".");
  }
}

function activeBranch(entries, leafId) {
  const byId = new Map();
  for (const entry of entries) {
    if (typeof entry.id !== "string" || !entry.id ||
        !(entry.parentId === null || typeof entry.parentId === "string")) {
      throw new Error("Pi entries need a non-empty id and a parentId.");
    }
    if (byId.has(entry.id)) throw new Error("Duplicate entry ID in Pi session.");
    byId.set(entry.id, entry);
  }

  const visited = new Set();
  const branch = [];
  for (let id = leafId; id !== null;) {
    if (visited.has(id)) throw new Error("Cycle in the selected Pi branch.");
    if (!byId.has(id)) throw new Error("Unknown leaf ID or missing parent in the selected Pi branch.");
    const entry = byId.get(id);
    branch.push(entry);
    visited.add(id);
    id = entry.parentId;
  }
  return branch.reverse();
}

function appendUsage(events, id, usage, summary) {
  if (usage === undefined || usage === null) return;
  events.push({
    id: id + "/usage",
    type: "usage",
    summary,
    usage: Object.fromEntries(TOKEN_FIELDS.map((field) => [field, usage[field]])),
  });
}

function toolAlias(aliases, rawId) {
  if (typeof rawId !== "string" || !rawId.trim()) {
    throw new Error("A Pi tool call or result is missing its call ID.");
  }
  if (!aliases.has(rawId)) aliases.set(rawId, "call-" + (aliases.size + 1));
  return aliases.get(rawId);
}

function appendMessage(events, aliases, id, message) {
  if (message?.role === "user") {
    events.push({ id, type: "user", summary: "User message" });
  } else if (message?.role === "assistant") {
    events.push({ id, type: "assistant", summary: "Assistant turn" });
    const content = Array.isArray(message.content) ? message.content : [];
    for (const [index, block] of content.entries()) {
      if (block?.type !== "toolCall") continue;
      const callId = toolAlias(aliases, block.id);
      events.push({ id: id + "/tool-" + index, type: "tool_call", tool: "tool",
        summary: "Tool called · " + callId, callId });
    }
    appendUsage(events, id, message.usage, "Assistant token usage");
  } else if (message?.role === "toolResult") {
    if (typeof message.isError !== "boolean") {
      throw new Error("A Pi tool result is missing its isError status.");
    }
    const callId = toolAlias(aliases, message.toolCallId);
    events.push({ id, type: "tool_result", callId, ok: !message.isError,
      summary: (message.isError ? "Error returned · " : "Result returned · ") + callId });
  }
}

/**
 * Project one Pi v3 branch onto a structural trace. Raw messages, arguments,
 * results, tool names, provider IDs and paths are never included in the result.
 */
export function parsePiSession(text, { leafId } = {}) {
  const lines = text.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  const records = lines.map(parseRecord);
  const [header, ...entries] = records;
  if (header.type !== "session" || header.version !== 3) {
    throw new Error("Expected a Pi v3 session header.");
  }
  if (!entries.length) throw new Error("The Pi session contains no entries.");

  const events = [];
  const aliases = new Map();
  const branch = activeBranch(entries, leafId ?? entries.at(-1).id);
  const positions = new Map(branch.map((entry, index) => [entry.id, index]));
  const rawEventStarts = new Array(branch.length);
  for (const [index, entry] of branch.entries()) {
    const id = "entry-" + (index + 1);
    rawEventStarts[index] = events.length;
    if (entry.type === "message") appendMessage(events, aliases, id, entry.message);
    if (entry.type === "usage") appendUsage(events, id, entry.usage, "Auxiliary model token usage");
    if (entry.type === "branch_summary") appendUsage(events, id, entry.usage, "Branch summary token usage");
    if (entry.type === "compaction") {
      const keptIndex = positions.get(entry.firstKeptEntryId);
      // firstKeptEntryId identifies a raw Pi entry. rawEventStarts maps it to
      // the first normalized event emitted for that entry (or the next event
      // if Pi metadata produced no normalized event). A malformed raw pointer
      // becomes an out-of-range normalized boundary for the evaluator to flag.
      const firstKeptEventIndex = keptIndex === undefined || keptIndex > index
        ? events.length + 1
        : rawEventStarts[keptIndex];
      events.push({
        id,
        type: "compaction",
        summary: "Pi compaction boundary",
        firstKeptEventIndex,
      });
      appendUsage(events, id, entry.usage, "Compaction token usage");
    }
  }
  if (!events.length) throw new Error("The selected Pi branch has no replayable events.");
  return { title: "Pi v3 session · " + branch.length + " branch entries", events };
}
