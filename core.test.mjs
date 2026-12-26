import test from "node:test";
import assert from "node:assert/strict";
import { cases } from "./fixtures.mjs";
import { evaluateTrace, TraceInputError } from "./core.mjs";

const checkById = (result, id) => {
  const found = result.checks.find((entry) => entry.id === id);
  assert.ok(found, `missing check ${id}`);
  return found;
};

test("fixture baselines pass applicable checks and candidates isolate their declared regression", () => {
  const expectedFailures = {
    "lost-receipt": "resume-retention",
    "stale-document": "source-claim-freshness",
    "orphan-result": "tool-result-links",
    "token-budget": "token-budget",
  };
  assert.equal(cases.length, 4);

  for (const fixture of cases) {
    const baseline = evaluateTrace(fixture.baseline);
    assert.ok(
      baseline.checks.every((entry) => entry.status !== "fail"),
      `${fixture.id} baseline failed: ${baseline.checks.filter((entry) => entry.status === "fail").map((entry) => entry.detail).join(" ")}`,
    );

    const candidate = evaluateTrace(fixture.candidate);
    const failures = candidate.checks.filter((entry) => entry.status === "fail");
    assert.deepEqual(failures.map((entry) => entry.id), [expectedFailures[fixture.id]]);
    assert.ok(failures[0].eventIds.length > 0, `${fixture.id} failure should identify events`);
  }
});

test("usage deltas aggregate into stable counters and total", () => {
  const result = evaluateTrace(cases.find((fixture) => fixture.id === "token-budget").baseline);
  assert.deepEqual(result.usage, {
    input: 82,
    output: 31,
    cacheRead: 11,
    cacheWrite: 6,
    total: 130,
  });
  assert.equal(result.eventCount, 2);
  assert.equal(checkById(result, "usage-validity").status, "pass");
  assert.equal(checkById(result, "token-budget").status, "pass");
});

test("tool results before a call and duplicate results report the related event IDs", () => {
  const trace = {
    title: "Check tool result ordering",
    events: [
      { id: "early-result", type: "tool_result", summary: "Result arrived first.", callId: "x", ok: true },
      { id: "call", type: "tool_call", summary: "Run a search.", callId: "x", tool: "search" },
      { id: "result-a", type: "tool_result", summary: "First result.", callId: "x", ok: true },
      { id: "result-b", type: "tool_result", summary: "Duplicate result.", callId: "x", ok: true },
    ],
  };
  const links = checkById(evaluateTrace(trace), "tool-result-links");
  assert.equal(links.status, "fail");
  assert.match(links.detail, /appears before/);
  assert.match(links.detail, /at most one result/);
  assert.deepEqual(new Set(links.eventIds), new Set(["early-result", "call", "result-a", "result-b"]));
});

test("duplicate call IDs make links ambiguous", () => {
  const trace = {
    title: "Check ambiguous call IDs",
    events: [
      { id: "call-a", type: "tool_call", summary: "First search.", callId: "same", tool: "search" },
      { id: "result-a", type: "tool_result", summary: "Search result.", callId: "same", ok: true },
      { id: "call-b", type: "tool_call", summary: "Second search.", callId: "same", tool: "search" },
    ],
  };
  const links = checkById(evaluateTrace(trace), "tool-result-links");
  assert.equal(links.status, "fail");
  assert.match(links.detail, /must be unique/);
  assert.ok(links.eventIds.includes("call-a"));
  assert.ok(links.eventIds.includes("call-b"));
});

test("resume requires a preceding checkpoint and successful required results retained", () => {
  const trace = {
    title: "Resume from an incomplete checkpoint",
    events: [
      { id: "lookup", type: "tool_call", summary: "Look up a sample record.", callId: "lookup-1", tool: "lookup" },
      { id: "failed-lookup", type: "tool_result", summary: "Lookup failed.", callId: "lookup-1", ok: false },
      { id: "checkpoint", type: "checkpoint", summary: "Save state.", retainedCallIds: ["lookup-1"], requiredCallIds: ["lookup-1"] },
      { id: "resume", type: "resume", summary: "Continue.", checkpointId: "checkpoint" },
    ],
  };
  const retention = checkById(evaluateTrace(trace), "resume-retention");
  assert.equal(retention.status, "fail");
  assert.match(retention.detail, /successful result/);
  assert.ok(retention.eventIds.includes("checkpoint"));
  assert.ok(retention.eventIds.includes("resume"));
});

test("claims must match the latest earlier source revision, and claims without sources fail", () => {
  const trace = {
    title: "Check source revisions",
    events: [
      { id: "source-old", type: "source", summary: "Read source revision 2.", key: "guide", revision: 2 },
      { id: "source-new", type: "source", summary: "Read source revision 3.", key: "guide", revision: 3 },
      { id: "stale-claim", type: "claim", summary: "Claim still cites revision 2.", key: "guide", revision: 2 },
      { id: "unobserved-claim", type: "claim", summary: "Claim cites an unseen key.", key: "other", revision: "a" },
    ],
  };
  const freshness = checkById(evaluateTrace(trace), "source-claim-freshness");
  assert.equal(freshness.status, "fail");
  assert.ok(freshness.eventIds.includes("source-new"));
  assert.ok(freshness.eventIds.includes("stale-claim"));
  assert.ok(freshness.eventIds.includes("unobserved-claim"));
});

test("missing or invalid token counters fail telemetry validation", () => {
  const result = evaluateTrace({
    title: "Validate token counters",
    maxTokens: 10,
    events: [
      {
        id: "usage-bad",
        type: "usage",
        summary: "One counter is negative and another is missing.",
        usage: { input: -1, output: 3, cacheRead: 0 },
      },
    ],
  });
  assert.equal(checkById(result, "usage-validity").status, "fail");
  assert.equal(checkById(result, "token-budget").status, "skip");
  assert.deepEqual(new Set(checkById(result, "usage-validity").eventIds), new Set(["usage-bad"]));
});

test("cap is skipped when telemetry is absent and enforced when it is present", () => {
  const absent = evaluateTrace({ title: "No telemetry", maxTokens: 4, events: [] });
  assert.equal(checkById(absent, "token-budget").status, "skip");

  const over = evaluateTrace({
    title: "Telemetry exceeds cap",
    maxTokens: 4,
    events: [{
      id: "usage-over",
      type: "usage",
      summary: "Record five tokens.",
      usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0 },
    }],
  });
  assert.equal(checkById(over, "token-budget").status, "fail");
  assert.deepEqual(checkById(over, "token-budget").eventIds, ["usage-over"]);
});

test("compaction boundary is skipped when no compaction event was observed", () => {
  const result = evaluateTrace({ title: "No compaction", events: [] });
  assert.equal(checkById(result, "compaction-tool-boundary").status, "skip");
});

test("malformed traces throw actionable input errors", () => {
  assert.throws(
    () => evaluateTrace({ title: "Bad trace", events: [{ id: "one", type: "tool_call", callId: "x" }] }),
    (error) => error instanceof TraceInputError && /trace.events\[0\].summary/.test(error.message),
  );
  assert.throws(
    () => evaluateTrace({ title: "Bad cap", maxTokens: -1, events: [] }),
    (error) => error instanceof TraceInputError && /trace.maxTokens/.test(error.message),
  );
  assert.throws(
    () => evaluateTrace({ title: "Duplicate events", events: [
      { id: "same", type: "user", summary: "First event." },
      { id: "same", type: "assistant", summary: "Second event." },
    ] }),
    (error) => error instanceof TraceInputError && /duplicate event ID/.test(error.message),
  );
});
