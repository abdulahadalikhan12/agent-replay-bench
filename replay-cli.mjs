#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { evaluateTrace } from "./core.mjs";
import { parsePiSession } from "./pi-session.mjs";

function parseArgs(args) {
  const usage = "Usage: node replay-cli.mjs <trace.json|pi-session.jsonl> [--leaf ID] [--max-tokens N] [--json]";
  const positional = [];
  let json = false;
  let leafId;
  let maxTokens;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--leaf") {
      leafId = args[++index];
      if (!leafId || leafId.startsWith("--")) throw new Error(usage);
    } else if (arg === "--max-tokens") {
      const limit = args[++index];
      maxTokens = Number(limit);
      if (!/^\d+$/.test(limit ?? "") || !Number.isSafeInteger(maxTokens)) {
        throw new Error("--max-tokens requires a non-negative safe integer.");
      }
    } else if (arg.startsWith("--")) {
      throw new Error("Unknown option " + JSON.stringify(arg) + ". " + usage);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1) {
    throw new Error(usage);
  }
  const pi = positional[0].toLowerCase().endsWith(".jsonl");
  if (leafId && !pi) throw new Error("--leaf is only available for Pi JSONL sessions.");
  return { inputPath: positional[0], json, pi, leafId, maxTokens };
}

function printHuman(trace, result) {
  console.log(`Trace: ${trace.title}`);
  console.log(`Events: ${result.eventCount}`);
  if (result.checks.some((check) => check.id === "usage-validity" && check.status === "pass")) {
    console.log(`Usage: input ${result.usage.input}, output ${result.usage.output}, cache read ${result.usage.cacheRead}, cache write ${result.usage.cacheWrite}, total ${result.usage.total}`);
  }
  console.log("Checks:");
  for (const item of result.checks) {
    const eventText = item.eventIds.length ? ` (events: ${item.eventIds.join(", ")})` : "";
    console.log(`  ${item.status.toUpperCase()} ${item.label}: ${item.detail}${eventText}`);
  }
  const failed = result.checks.some((item) => item.status === "fail");
  const applicable = result.checks.some((item) => item.status !== "skip");
  console.log(failed ? "Decision: REGRESSION" : applicable ? "Decision: PASS" : "Decision: NO APPLICABLE CHECKS");
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }

  let trace;
  let result;
  try {
    const source = await readFile(options.inputPath, "utf8");
    trace = options.pi ? parsePiSession(source, { leafId: options.leafId }) : JSON.parse(source);
    if (options.maxTokens !== undefined && trace && typeof trace === "object" && !Array.isArray(trace)) {
      trace.maxTokens = options.maxTokens;
    }
    result = evaluateTrace(trace);
  } catch (error) {
    if (options.json) {
      console.log(JSON.stringify({ error: error.message, code: "bad_input" }));
    } else {
      console.error(`Bad input: ${error.message}`);
    }
    process.exitCode = 2;
    return;
  }

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printHuman(trace, result);
  }
  process.exitCode = result.checks.some((item) => item.status === "fail") ? 1 : 0;
}

await main();
