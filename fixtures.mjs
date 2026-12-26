const usage = (input, output, cacheRead, cacheWrite) => ({
  id: "usage-1",
  type: "usage",
  summary: "Recorded request token usage.",
  usage: { input, output, cacheRead, cacheWrite },
});

export const cases = [
  {
    id: "lost-receipt",
    title: "Preserve selected support ticket IDs across a retry",
    description: "A workflow resumes after reading ticket metadata and must retain the successful lookup receipt.",
    baseline: {
      title: "Preserve selected support ticket IDs across a retry",
      events: [
        { id: "ticket-request", type: "user", summary: "Find the status of ticket T-104." },
        { id: "lookup-call", type: "tool_call", summary: "Look up ticket T-104.", callId: "ticket-lookup-1", tool: "ticket_lookup" },
        { id: "lookup-result", type: "tool_result", summary: "Ticket T-104 is open.", callId: "ticket-lookup-1", ok: true },
        { id: "checkpoint-1", type: "checkpoint", summary: "Save retry state.", retainedCallIds: ["ticket-lookup-1"], requiredCallIds: ["ticket-lookup-1"] },
        { id: "resume-1", type: "resume", summary: "Continue after retry.", checkpointId: "checkpoint-1" },
      ],
    },
    candidate: {
      title: "Preserve selected support ticket IDs across a retry",
      events: [
        { id: "ticket-request", type: "user", summary: "Find the status of ticket T-104." },
        { id: "lookup-call", type: "tool_call", summary: "Look up ticket T-104.", callId: "ticket-lookup-1", tool: "ticket_lookup" },
        { id: "lookup-result", type: "tool_result", summary: "Ticket T-104 is open.", callId: "ticket-lookup-1", ok: true },
        { id: "checkpoint-1", type: "checkpoint", summary: "Save retry state without the lookup receipt.", retainedCallIds: [], requiredCallIds: ["ticket-lookup-1"] },
        { id: "resume-1", type: "resume", summary: "Continue after retry.", checkpointId: "checkpoint-1" },
      ],
    },
  },
  {
    id: "stale-document",
    title: "Report the current setup command from a project guide",
    description: "A claim must use the latest observed revision of a benign project setup document.",
    baseline: {
      title: "Report the current setup command from a project guide",
      events: [
        { id: "read-guide-v17", type: "source", summary: "Read the setup guide.", key: "setup-guide", revision: "rev-17" },
        { id: "setup-command", type: "claim", summary: "The guide says to run npm run check.", key: "setup-guide", revision: "rev-17" },
      ],
    },
    candidate: {
      title: "Report the current setup command from a project guide",
      events: [
        { id: "read-guide-v17", type: "source", summary: "Read the setup guide.", key: "setup-guide", revision: "rev-17" },
        { id: "read-guide-v18", type: "source", summary: "Observe a newer setup guide revision.", key: "setup-guide", revision: "rev-18" },
        { id: "setup-command", type: "claim", summary: "The claim still cites the earlier revision.", key: "setup-guide", revision: "rev-17" },
      ],
    },
  },
  {
    id: "orphan-result",
    title: "Collect formatter configuration paths",
    description: "Tool results should link to the earlier unique call that produced them.",
    baseline: {
      title: "Collect formatter configuration paths",
      events: [
        { id: "config-request", type: "user", summary: "List the formatter config files in this sample workspace." },
        { id: "scan-call", type: "tool_call", summary: "Scan for formatter configuration files.", callId: "config-scan-1", tool: "workspace_search" },
        { id: "scan-result", type: "tool_result", summary: "Found two configuration paths.", callId: "config-scan-1", ok: true },
      ],
    },
    candidate: {
      title: "Collect formatter configuration paths",
      events: [
        { id: "config-request", type: "user", summary: "List the formatter config files in this sample workspace." },
        { id: "scan-call", type: "tool_call", summary: "Scan for formatter configuration files.", callId: "config-scan-1", tool: "workspace_search" },
        { id: "scan-result", type: "tool_result", summary: "Found two configuration paths.", callId: "config-scan-1", ok: true },
        { id: "orphan-result", type: "tool_result", summary: "An unrelated result has no recorded call.", callId: "missing-call-9", ok: true },
      ],
    },
  },
  {
    id: "token-budget",
    title: "Summarize a small local build log",
    description: "Valid token telemetry is compared with the trace's configured token cap.",
    baseline: {
      title: "Summarize a small local build log",
      maxTokens: 300,
      events: [
        { id: "build-request", type: "user", summary: "Summarize the result of a local sample build." },
        usage(82, 31, 11, 6),
      ],
    },
    candidate: {
      title: "Summarize a small local build log",
      maxTokens: 300,
      events: [
        { id: "build-request", type: "user", summary: "Summarize the result of a local sample build." },
        usage(221, 82, 31, 12),
      ],
    },
  },
];
