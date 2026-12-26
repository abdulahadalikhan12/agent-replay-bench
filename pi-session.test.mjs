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
  assert.equal(check(report, "resume-retention").status, "skip");
  assert.ok(trace.events.some((event) => event.summary === "Context compacted · retained from entry 2"));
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
  assert.throws(() => parsePiSession(example.replace('"firstKeptEntryId":"a1"', '"firstKeptEntryId":"bad"')), /kept boundary/);
});
