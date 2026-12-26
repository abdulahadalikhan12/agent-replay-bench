/**
 * Reliability checks for normalized agent traces.
 *
 * The evaluator intentionally checks ordering and metadata only. It does not
 * infer whether a tool result or a claim is semantically correct.
 */

const EVENT_TYPES = new Set([
  "user",
  "assistant",
  "tool_call",
  "tool_result",
  "checkpoint",
  "resume",
  "source",
  "claim",
  "usage",
  "compaction",
]);

export class TraceInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "TraceInputError";
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireString(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TraceInputError(`Invalid ${field}: expected a non-empty string.`);
  }
}

function requireStringArray(value, field) {
  if (!Array.isArray(value)) {
    throw new TraceInputError(`Invalid ${field}: expected an array of non-empty strings.`);
  }
  const seen = new Set();
  value.forEach((entry, index) => {
    requireString(entry, `${field}[${index}]`);
    if (seen.has(entry)) {
      throw new TraceInputError(`Invalid ${field}[${index}]: duplicate call ID ${JSON.stringify(entry)}.`);
    }
    seen.add(entry);
  });
}

function validateTrace(trace) {
  if (!isRecord(trace)) {
    throw new TraceInputError("Invalid trace: expected an object with title and events.");
  }
  requireString(trace.title, "trace.title");
  if (!Array.isArray(trace.events)) {
    throw new TraceInputError("Invalid trace.events: expected an array.");
  }
  if (
    Object.hasOwn(trace, "maxTokens") &&
    (!Number.isSafeInteger(trace.maxTokens) || trace.maxTokens < 0)
  ) {
    throw new TraceInputError("Invalid trace.maxTokens: expected a non-negative safe integer.");
  }

  const eventIds = new Set();
  trace.events.forEach((event, index) => {
    const field = `trace.events[${index}]`;
    if (!isRecord(event)) {
      throw new TraceInputError(`Invalid ${field}: expected an event object.`);
    }
    requireString(event.id, `${field}.id`);
    if (eventIds.has(event.id)) {
      throw new TraceInputError(`Invalid ${field}.id: duplicate event ID ${JSON.stringify(event.id)}.`);
    }
    eventIds.add(event.id);
    if (!EVENT_TYPES.has(event.type)) {
      throw new TraceInputError(
        `Invalid ${field}.type: expected one of ${[...EVENT_TYPES].join(", ")}.`,
      );
    }
    requireString(event.summary, `${field}.summary`);

    switch (event.type) {
      case "tool_call":
        requireString(event.callId, `${field}.callId`);
        requireString(event.tool, `${field}.tool`);
        break;
      case "tool_result":
        requireString(event.callId, `${field}.callId`);
        if (typeof event.ok !== "boolean") {
          throw new TraceInputError(`Invalid ${field}.ok: expected true or false.`);
        }
        break;
      case "checkpoint":
        requireStringArray(event.retainedCallIds, `${field}.retainedCallIds`);
        if (Object.hasOwn(event, "requiredCallIds")) {
          requireStringArray(event.requiredCallIds, `${field}.requiredCallIds`);
        }
        break;
      case "resume":
        requireString(event.checkpointId, `${field}.checkpointId`);
        break;
      case "source":
      case "claim":
        requireString(event.key, `${field}.key`);
        if (
          !(typeof event.revision === "string" && event.revision.trim() !== "") &&
          !(typeof event.revision === "number" && Number.isFinite(event.revision))
        ) {
          throw new TraceInputError(
            `Invalid ${field}.revision: expected a non-empty string or finite number.`,
          );
        }
        break;
      case "usage":
        if (!isRecord(event.usage)) {
          throw new TraceInputError(`Invalid ${field}.usage: expected an object with token counters.`);
        }
        break;
      default:
        break;
    }
  });
}

function check(id, label, status, detail, eventIds = []) {
  return { id, label, status, detail, eventIds: [...new Set(eventIds)] };
}

function collectToolCalls(events) {
  const calls = new Map();
  events.forEach((event, index) => {
    if (event.type !== "tool_call") return;
    const entries = calls.get(event.callId) ?? [];
    entries.push({ event, index });
    calls.set(event.callId, entries);
  });
  return calls;
}

function evaluateToolLinks(events, calls) {
  const results = new Map();
  const problems = [];

  events.forEach((event, index) => {
    if (event.type !== "tool_result") return;
    const linked = results.get(event.callId) ?? [];
    linked.push({ event, index });
    results.set(event.callId, linked);
  });

  for (const [callId, entries] of calls) {
    if (entries.length > 1) {
      problems.push({
        ids: entries.map(({ event }) => event.id),
        detail: `Call ID ${JSON.stringify(callId)} is used by ${entries.length} tool calls; each call ID must be unique.`,
      });
    }
  }

  for (const [callId, linkedResults] of results) {
    const callEntries = calls.get(callId) ?? [];
    if (callEntries.length === 0) {
      for (const { event } of linkedResults) {
        problems.push({
          ids: [event.id],
          detail: `Tool result ${JSON.stringify(event.id)} has no matching earlier tool call for call ID ${JSON.stringify(callId)}.`,
        });
      }
      continue;
    }
    if (callEntries.length > 1) {
      for (const { event } of linkedResults) {
        problems.push({
          ids: [event.id, ...callEntries.map(({ event: call }) => call.id)],
          detail: `Tool result ${JSON.stringify(event.id)} links to ambiguous duplicate call ID ${JSON.stringify(callId)}.`,
        });
      }
      continue;
    }
    const [{ event: callEvent, index: callIndex }] = callEntries;
    for (const { event, index } of linkedResults) {
      if (callIndex >= index) {
        problems.push({
          ids: [event.id, callEvent.id],
          detail: `Tool result ${JSON.stringify(event.id)} appears before its tool call ${JSON.stringify(callEvent.id)}.`,
        });
      }
    }
    if (linkedResults.length > 1) {
      problems.push({
        ids: [callEvent.id, ...linkedResults.map(({ event }) => event.id)],
        detail: `Call ID ${JSON.stringify(callId)} has ${linkedResults.length} tool results; a call must have at most one result.`,
      });
    }
  }

  if (calls.size === 0 && results.size === 0) {
    return check("tool-result-links", "Tool result links", "skip", "No tool calls or results were recorded.");
  }
  const allIds = events
    .filter((event) => event.type === "tool_call" || event.type === "tool_result")
    .map((event) => event.id);
  if (problems.length === 0) {
    return check(
      "tool-result-links",
      "Tool result links",
      "pass",
      `All ${results.size} result call ID group(s) link to one earlier unique call; no duplicate results were found.`,
    );
  }
  const detail = problems.map((problem) => problem.detail).join(" ");
  const ids = problems.flatMap((problem) => problem.ids);
  return check("tool-result-links", "Tool result links", "fail", detail, ids.length ? ids : allIds);
}

function evaluateResumeRetention(events, calls) {
  const resumes = events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => event.type === "resume");
  if (resumes.length === 0) {
    return check("resume-retention", "Resume checkpoint retention", "skip", "No resume events were recorded.");
  }

  const checkpoints = new Map(
    events
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => event.type === "checkpoint")
      .map(({ event, index }) => [event.id, { event, index }]),
  );
  const issues = [];

  for (const { event: resume, index: resumeIndex } of resumes) {
    const checkpointInfo = checkpoints.get(resume.checkpointId);
    if (!checkpointInfo || checkpointInfo.index >= resumeIndex) {
      issues.push({
        ids: [resume.id, ...(checkpointInfo ? [checkpointInfo.event.id] : [])],
        detail: `Resume ${JSON.stringify(resume.id)} does not reference a preceding checkpoint with ID ${JSON.stringify(resume.checkpointId)}.`,
      });
      continue;
    }

    const { event: checkpoint, index: checkpointIndex } = checkpointInfo;
    const retained = new Set(checkpoint.retainedCallIds);
    for (const requiredCallId of checkpoint.requiredCallIds ?? []) {
      const callEntries = calls.get(requiredCallId) ?? [];
      const priorCall = callEntries.length === 1 && callEntries[0].index < checkpointIndex
        ? callEntries[0]
        : undefined;
      const successfulResult = events
        .map((candidate, candidateIndex) => ({ candidate, candidateIndex }))
        .find(({ candidate, candidateIndex }) =>
          candidate.type === "tool_result" &&
          candidate.callId === requiredCallId &&
          candidate.ok === true &&
          candidateIndex < checkpointIndex,
        );

      if (!priorCall || !successfulResult) {
        issues.push({
          ids: [resume.id, checkpoint.id, ...callEntries.map(({ event }) => event.id), ...(successfulResult ? [successfulResult.candidate.id] : [])],
          detail: `Checkpoint ${JSON.stringify(checkpoint.id)} requires call ID ${JSON.stringify(requiredCallId)}, but no unique earlier call with a successful result exists before the checkpoint.`,
        });
        continue;
      }
      if (!retained.has(requiredCallId)) {
        issues.push({
          ids: [resume.id, checkpoint.id, priorCall.event.id, successfulResult.candidate.id],
          detail: `Checkpoint ${JSON.stringify(checkpoint.id)} omits required successful call ID ${JSON.stringify(requiredCallId)} from retainedCallIds.`,
        });
      }
    }
  }

  if (issues.length === 0) {
    return check(
      "resume-retention",
      "Resume checkpoint retention",
      "pass",
      `All ${resumes.length} resume event(s) reference preceding checkpoints, and each declared required call has a successful result retained.`,
    );
  }
  return check(
    "resume-retention",
    "Resume checkpoint retention",
    "fail",
    issues.map((issue) => issue.detail).join(" "),
    issues.flatMap((issue) => issue.ids),
  );
}

function evaluateSourceClaims(events) {
  const latestSourceByKey = new Map();
  const issues = [];
  let claimCount = 0;

  events.forEach((event, index) => {
    if (event.type === "source") {
      latestSourceByKey.set(event.key, { event, index });
      return;
    }
    if (event.type !== "claim") return;
    claimCount += 1;
    const source = latestSourceByKey.get(event.key);
    if (!source) {
      issues.push({
        ids: [event.id],
        detail: `Claim ${JSON.stringify(event.id)} for key ${JSON.stringify(event.key)} has no preceding observed source revision.`,
      });
    } else if (!Object.is(event.revision, source.event.revision)) {
      issues.push({
        ids: [source.event.id, event.id],
        detail: `Claim ${JSON.stringify(event.id)} cites revision ${JSON.stringify(event.revision)}, while the latest preceding source ${JSON.stringify(source.event.id)} has revision ${JSON.stringify(source.event.revision)}.`,
      });
    }
  });

  if (claimCount === 0) {
    return check("source-claim-freshness", "Source claim freshness", "skip", "No claims were recorded.");
  }
  if (issues.length === 0) {
    return check(
      "source-claim-freshness",
      "Source claim freshness",
      "pass",
      `All ${claimCount} claim(s) match the latest preceding observed source revision for their key.`,
    );
  }
  return check(
    "source-claim-freshness",
    "Source claim freshness",
    "fail",
    issues.map((issue) => issue.detail).join(" "),
    issues.flatMap((issue) => issue.ids),
  );
}

// Range-add / point-query index. A retained result covers every boundary after
// its unique call through the result itself. Insert only as results are seen,
// so a compaction query can only observe results preceding that boundary.
class RangeWitnessIndex {
  constructor(eventCount) {
    let size = 1;
    while (size < Math.max(1, eventCount)) size *= 2;
    this.size = size;
    this.witnessByNode = new Array(size * 2);
  }

  add(start, end, witness) {
    let left = start + this.size;
    let right = end + this.size + 1;
    while (left < right) {
      if (left % 2 === 1) this.witnessByNode[left++] ??= witness;
      if (right % 2 === 1) this.witnessByNode[--right] ??= witness;
      left = Math.floor(left / 2);
      right = Math.floor(right / 2);
    }
  }

  at(index) {
    for (let node = this.size + index; node > 0; node = Math.floor(node / 2)) {
      if (this.witnessByNode[node]) return this.witnessByNode[node];
    }
    return undefined;
  }
}

function evaluateCompactionToolBoundary(events, calls) {
  const compactionCount = events.reduce((count, event) => count + Number(event.type === "compaction"), 0);
  if (compactionCount === 0) {
    return check(
      "compaction-tool-boundary",
      "Compaction tool boundary",
      "skip",
      "No compaction boundaries were recorded.",
    );
  }

  const witnesses = new RangeWitnessIndex(events.length);
  const issues = [];
  events.forEach((event, index) => {
    if (event.type === "tool_result") {
      const callEntries = calls.get(event.callId) ?? [];
      if (callEntries.length === 1 && callEntries[0].index < index) {
        const call = callEntries[0];
        // For boundary k, callIndex < k <= resultIndex means the call was
        // summarized away while its result remains explicitly in context.
        witnesses.add(call.index + 1, index, { callEvent: call.event, resultEvent: event });
      }
      return;
    }
    if (event.type !== "compaction") return;

    const boundary = event.firstKeptEventIndex;
    if (!Number.isSafeInteger(boundary) || boundary < 0 || boundary > index) {
      issues.push({
        ids: [event.id],
        detail: `Compaction ${JSON.stringify(event.id)} has invalid firstKeptEventIndex ${JSON.stringify(boundary)}; expected an integer from 0 through its current event index ${index}.`,
      });
      return;
    }
    const witness = witnesses.at(boundary);
    if (witness) {
      issues.push({
        ids: [event.id, witness.callEvent.id, witness.resultEvent.id],
        detail: `Compaction ${JSON.stringify(event.id)} retains tool result ${JSON.stringify(witness.resultEvent.id)} at its boundary while the unique call ${JSON.stringify(witness.callEvent.id)} is before the retained range.`,
      });
    }
  });

  if (issues.length === 0) {
    return check(
      "compaction-tool-boundary",
      "Compaction tool boundary",
      "pass",
      `All ${compactionCount} compaction boundary/boundaries are valid; no retained result was separated from its unique earlier call.`,
    );
  }
  return check(
    "compaction-tool-boundary",
    "Compaction tool boundary",
    "fail",
    issues.map((issue) => issue.detail).join(" "),
    issues.flatMap((issue) => issue.ids),
  );
}

const TOKEN_FIELDS = ["input", "output", "cacheRead", "cacheWrite"];

function evaluateUsage(trace) {
  const usageEvents = trace.events.filter((event) => event.type === "usage");
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const invalid = [];

  for (const event of usageEvents) {
    for (const field of TOKEN_FIELDS) {
      const value = event.usage[field];
      if (!Number.isSafeInteger(value) || value < 0) {
        invalid.push({ eventId: event.id, field, value });
      } else {
        totals[field] += value;
        if (!Number.isSafeInteger(totals[field])) {
          invalid.push({ eventId: event.id, field, value: totals[field], aggregate: true });
        }
      }
    }
  }
  totals.total = totals.input + totals.output + totals.cacheRead + totals.cacheWrite;
  if (!Number.isSafeInteger(totals.total)) {
    invalid.push({
      eventId: usageEvents.at(-1)?.id,
      field: "total",
      value: totals.total,
      aggregate: true,
    });
  }

  const usageCheck = usageEvents.length === 0
    ? check("usage-validity", "Token telemetry", "skip", "No token telemetry was recorded.")
    : invalid.length === 0
      ? check(
        "usage-validity",
        "Token telemetry",
        "pass",
        `All token counters are non-negative safe integers across ${usageEvents.length} usage event(s).`,
      )
      : check(
        "usage-validity",
        "Token telemetry",
        "fail",
        invalid.map(({ eventId, field, value, aggregate }) =>
          `${JSON.stringify(eventId)}.${field} is ${aggregate ? "an unsafe aggregate" : `not a non-negative safe integer (${String(value)})`}.`,
        ).join(" "),
        invalid.map(({ eventId }) => eventId).filter(Boolean),
      );

  let budgetCheck;
  if (!Object.hasOwn(trace, "maxTokens")) {
    budgetCheck = check("token-budget", "Token budget", "skip", "No maxTokens cap was configured.");
  } else if (usageEvents.length === 0) {
    budgetCheck = check(
      "token-budget",
      "Token budget",
      "skip",
      "A maxTokens cap is configured, but no token telemetry was recorded.",
    );
  } else if (totals.total > trace.maxTokens) {
    budgetCheck = check(
      "token-budget",
      "Token budget",
      "fail",
      `Recorded total ${totals.total} exceeds maxTokens ${trace.maxTokens}.`,
      usageEvents.map((event) => event.id),
    );
  } else if (invalid.length > 0) {
    budgetCheck = check(
      "token-budget",
      "Token budget",
      "skip",
      "Cannot compare the cap reliably because token telemetry failed validation.",
      invalid.map(({ eventId }) => eventId).filter(Boolean),
    );
  } else {
    budgetCheck = check(
      "token-budget",
      "Token budget",
      "pass",
      `Recorded total ${totals.total} is within maxTokens ${trace.maxTokens}.`,
    );
  }

  return { usage: totals, checks: [usageCheck, budgetCheck] };
}

/** Evaluate a normalized trace and return stable, display-ready checks. */
export function evaluateTrace(trace) {
  validateTrace(trace);
  const calls = collectToolCalls(trace.events);
  const telemetry = evaluateUsage(trace);
  return {
    checks: [
      evaluateToolLinks(trace.events, calls),
      evaluateCompactionToolBoundary(trace.events, calls),
      evaluateResumeRetention(trace.events, calls),
      evaluateSourceClaims(trace.events),
      ...telemetry.checks,
    ],
    usage: telemetry.usage,
    eventCount: trace.events.length,
  };
}
