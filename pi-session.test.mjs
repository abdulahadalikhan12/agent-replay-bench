import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { evaluateTrace } from "./core.mjs";
import { parsePiSession } from "./pi-session.mjs";

const example = await readFile(new URL("./examples/branched-session.jsonl", import.meta.url), "utf8");
const check = (report, id) => report.checks.find((item) => item.id === id);

test("Pi selects one branch, includes compaction usage and keeps recovery unscored", () => {
  const trace = parsePiSession(example);
  const report = evaluateTrace(trace);
  assert.equal(report.usage.total, 95);
  assert.equal(check(report, "tool-result-links").status, "pass");
  assert.equal(check(report, "compaction-tool-boundary").status, "pass");
  assert.equal(check(report, "resume-retention").status, "skip");
  assert.ok(trace.events.some((event) => event.type === "compaction"));
});

test("moving Pi kept boundary from the call to its result reports both result and compaction", () => {
  const movedBoundary = example.replace('"firstKeptEntryId":"a1"', '"firstKeptEntryId":"a2"');
  const trace = parsePiSession(movedBoundary);
  const report = evaluateTrace(trace);
  const boundary = check(report, "compaction-tool-boundary");
  const compaction = trace.events.find((event) => event.type === "compaction");
  const result = trace.events.find((event) => event.type === "tool_result");

  assert.equal(boundary.status, "fail");
  assert.match(boundary.detail, /retains tool result/);
  assert.ok(boundary.eventIds.includes(compaction.id));
  assert.ok(boundary.eventIds.includes(result.id));
});

test("current compaction index means retain none and does not flag older tool history", () => {
  const retainNone = example.replace('"firstKeptEntryId":"a1"', '"firstKeptEntryId":"c0"');
  const trace = parsePiSession(retainNone);
  const compaction = trace.events.find((event) => event.type === "compaction");
  const boundary = check(evaluateTrace(trace), "compaction-tool-boundary");

  assert.equal(compaction.firstKeptEventIndex, trace.events.indexOf(compaction));
  assert.equal(boundary.status, "pass");
  assert.deepEqual(boundary.eventIds, []);
});

test("malformed normalized and Pi kept bounds fail the compaction check", () => {
  const malformed = evaluateTrace({
    title: "Malformed compaction",
    events: [{
      id: "bad-boundary",
      type: "compaction",
      summary: "Invalid boundary.",
      firstKeptEventIndex: 1,
    }],
  });
  assert.equal(check(malformed, "compaction-tool-boundary").status, "fail");
  assert.deepEqual(check(malformed, "compaction-tool-boundary").eventIds, ["bad-boundary"]);

  const badPiPointer = example.replace('"firstKeptEntryId":"a1"', '"firstKeptEntryId":"missing"');
  const piReport = evaluateTrace(parsePiSession(badPiPointer));
  assert.equal(check(piReport, "compaction-tool-boundary").status, "fail");
});

test("selecting the other leaf exposes that branch's orphan result", () => {
  const report = evaluateTrace(parsePiSession(example, { leafId: "bad" }));
  assert.equal(check(report, "tool-result-links").status, "fail");
  assert.equal(report.usage.total, 40);
});

test("Pi projection keeps private content and raw identifiers out of the normalized trace", () => {
  const exported = JSON.stringify(parsePiSession(example));
  for (const marker of ["/demo", "status.txt", "Find the build status.", "Synthetic summary.", "build-read"]) {
    assert.ok(!exported.includes(marker), marker);
  }
});

test("rejects malformed JSON, unsupported versions and impossible branch references", () => {
  assert.throws(() => parsePiSession(example + "{bad"), /line 8/);
  assert.throws(() => parsePiSession(example.replace('"version":3', '"version":2')), /v3/);
  assert.throws(() => parsePiSession(example, { leafId: "unknown" }), /missing parent/);
  assert.throws(() => parsePiSession(example.replace('"parentId":null', '"parentId":"a0"')), /Cycle/);
});
