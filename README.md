# Agent Replay Bench

Agent Replay Bench checks recorded AI agent sessions for structural regressions. Import two traces, compare the checks, and jump from a failure to the exact events involved. Use the same evaluator in the command line or CI.

[Live demo](https://abdulahadalikhan12.github.io/agent-replay-bench/) · [Pi session format](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md)

## Run it

```sh
node --test
node replay-cli.mjs examples/branched-session.jsonl --max-tokens 110
node replay-cli.mjs examples/branched-session.jsonl --leaf bad --json
python -m http.server 8080
```

Node.js 22+ runs the CLI and tests without installing dependencies. Open http://localhost:8080 for the browser workbench. The sample's last-written branch passes tool linkage and uses 95 recorded tokens. Selecting the alternate leaf `bad` shows an orphan result and exits with status 1.

The CLI exits 0 when no check fails, 1 when a check fails, and 2 for unreadable or malformed inputs. A skipped check had insufficient data or no configured rule. For a required gate, check that its report status is `pass`.

## What it checks

| Rule | Evidence it reads |
|---|---|
| Tool result linkage | The calling event precedes its unique result and the call IDs match. |
| Compaction tool boundary | A retained tool result must not be separated from its unique earlier call by an observed compaction boundary. |
| Resume retention | An explicit resume points to a preceding checkpoint that preserves its declared successful tool receipts. |
| Source freshness | An explicit claim references the latest revision previously recorded for its source. |
| Token telemetry | Recorded input, output, cache-read and cache-write counters are non-negative safe integers. |
| Token budget | The sum of those four counters fits the optional configured cap. This measures recorded tokens, including cache activity. |

The four synthetic fixture pairs isolate a lost receipt, stale citation, orphan result, and budget overrun. All four baselines pass the applicable checks and each candidate fails its intended check. They are regression fixtures, so these results describe coverage of known faults.

## Input and privacy

The [synthetic Pi fixture](examples/branched-session.jsonl) follows the Pi v3 JSONL schema. The adapter walks the parent chain of the last entry, or the leaf selected via `--leaf`. It imports message roles, structural tool pairing, compaction boundaries, and recorded usage. Pi's `firstKeptEntryId` is mapped to the first normalized event emitted at that raw entry. Prompt text, tool names, arguments, result contents and raw call IDs are discarded from the projection. Raw browser imports stay in the browser. The alternate branch in the fixture is deliberately faulty.

A normalized JSON trace has `title`, optional `maxTokens`, and an `events` array ordered by observation. Each event has a unique `id`, a `type`, and a display `summary`. See [fixture definitions](fixtures.mjs) for each event type and its data. Explicit recovery and source annotations enable the two additional checks. Normalized traces can contain whatever labels you include, so review them before sharing.

The compaction check only flags a structural case where a tool result remains in the kept range after its unique call falls before the boundary. It does not inspect the summary text, tool output, or whether Pi actually supplied the expected context to a later model request. The Pi adapter evaluates structural history and recorded usage. Semantic correctness, actual context persistence, provider billing, and end-to-end model behavior require separate evidence. Pi sessions can skip explicit recovery and claim checks. This is an independent project that uses the public Pi file format.

## License

MIT.
