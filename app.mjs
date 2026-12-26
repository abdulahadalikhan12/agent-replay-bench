import { evaluateTrace } from "./core.mjs";
import { cases } from "./fixtures.mjs";
import { parsePiSession } from "./pi-session.mjs";

const byId = (id) => document.getElementById(id);
const labels = { pass: "Pass", fail: "Fail", skip: "Skipped" };
const format = new Intl.NumberFormat();
const selection = { scenario: cases[0], baseline: cases[0].baseline, candidate: cases[0].candidate };
const eventNames = {
  user: "User", assistant: "Assistant", tool_call: "Tool call", tool_result: "Tool result",
  checkpoint: "Checkpoint", resume: "Resume", source: "Source", claim: "Claim",
  usage: "Token usage", compaction: "Compaction",
};
const scenarioLabels = {
  "lost-receipt": "Lost tool receipt",
  "stale-document": "Stale document revision",
  "orphan-result": "Orphan tool result",
  "token-budget": "Token budget overrun",
};

function element(tag, className, content) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (content !== undefined) el.textContent = content;
  return el;
}

function statusBadge(status, label = labels[status]) {
  const badge = element("span", "badge", label);
  badge.dataset.state = status;
  return badge;
}

function reportFor(side) {
  return evaluateTrace(selection[side]);
}

function tokenTotal(report) {
  const validity = report.checks.find((check) => check.id === "usage-validity");
  return validity.status === "pass" ? format.format(report.usage.total) : "—";
}

function renderMetrics(baseline, candidate) {
  const failureCount = candidate.checks.filter((check) => check.status === "fail").length;
  const baselineStatuses = new Map(baseline.checks.map((check) => [check.id, check.status]));
  const regressions = candidate.checks.filter((check) => check.status === "fail" && baselineStatuses.get(check.id) === "pass").length;
  const stats = [
    ["Baseline tokens", tokenTotal(baseline)],
    ["Candidate tokens", tokenTotal(candidate)],
    ["New regressions", format.format(regressions)],
  ];
  byId("metrics").replaceChildren(...stats.map(([label, value]) => {
    const metric = element("div", "metric");
    metric.append(element("div", "metric-label", label), element("div", "metric-value", value));
    return metric;
  }));
  const verdict = byId("verdict");
  const hasApplicable = candidate.checks.some((check) => check.status !== "skip");
  verdict.dataset.state = failureCount ? "fail" : hasApplicable ? "pass" : "skip";
  verdict.textContent = failureCount ? failureCount + (failureCount === 1 ? " check failed" : " checks failed")
    : hasApplicable ? "All applicable checks pass" : "No applicable checks";
}

function checkCell(check, side, indices) {
  const cell = element("td");
  cell.append(statusBadge(check.status), element("span", "check-detail", check.detail));
  for (const id of check.eventIds) {
    if (!indices.has(id)) continue;
    const index = indices.get(id);
    const link = element("a", "event-link", "Event " + (index + 1));
    link.href = "#trace-event-" + (index + 1);
    link.setAttribute("aria-label", "Show " + side + " event " + (index + 1));
    link.addEventListener("click", (event) => {
      event.preventDefault();
      byId("trace-view").value = side;
      renderTimeline(reportFor(side), side);
      document.getElementById(link.hash.slice(1))?.focus();
    });
    cell.append(link);
  }
  return cell;
}

function renderChecks(baseline, candidate) {
  const indexFor = (side) => new Map(selection[side].events.map((event, index) => [event.id, index]));
  const left = indexFor("baseline");
  const right = indexFor("candidate");
  const baselineById = new Map(baseline.checks.map((check) => [check.id, check]));
  byId("checks").replaceChildren(...candidate.checks.map((check) => {
    const row = element("tr");
    const name = element("th", "", check.label);
    name.scope = "row";
    row.append(name, checkCell(baselineById.get(check.id), "baseline", left), checkCell(check, "candidate", right));
    return row;
  }));
}

function renderTimeline(report, side) {
  const trace = selection[side];
  const flagged = new Set(report.checks.filter((check) => check.status === "fail").flatMap((check) => check.eventIds));
  byId("trace-label").textContent = trace.title + " · " + trace.events.length + " events";
  const rows = trace.events.map((event, index) => {
    const row = element("li");
    row.id = "trace-event-" + (index + 1);
    row.tabIndex = -1;
    row.dataset.flagged = flagged.has(event.id);
    row.append(
      element("span", "event-index", String(index + 1).padStart(2, "0")),
      element("span", "event-type", eventNames[event.type]),
      element("span", "event-summary", (flagged.has(event.id) ? "Flagged · " : "") + event.summary),
    );
    return row;
  });
  if (!rows.length) rows.push(element("li", "", "No events in this trace."));
  byId("timeline").replaceChildren(...rows);
}

function render() {
  const baseline = reportFor("baseline");
  const candidate = reportFor("candidate");
  const side = byId("trace-view").value;
  byId("scenario-title").textContent = selection.scenario?.title ?? "Imported comparison";
  byId("scenario-description").textContent = selection.scenario?.description
    ?? "Compare the loaded baseline and candidate. Skipped checks lack the telemetry or annotations they need.";
  for (const button of byId("scenarios").children) {
    button.setAttribute("aria-pressed", String(button.dataset.scenario === selection.scenario?.id));
  }
  renderMetrics(baseline, candidate);
  renderChecks(baseline, candidate);
  renderTimeline(side === "baseline" ? baseline : candidate, side);
}

function importStatus(message, error = false) {
  const status = byId("import-status");
  status.textContent = message;
  status.dataset.error = error;
}

for (const scenario of cases) {
  const button = element("button", "scenario-button", scenarioLabels[scenario.id] ?? scenario.title);
  button.type = "button";
  button.dataset.scenario = scenario.id;
  button.addEventListener("click", () => {
    Object.assign(selection, { scenario, baseline: scenario.baseline, candidate: scenario.candidate });
    byId("trace-view").value = "candidate";
    importStatus("");
    render();
  });
  byId("scenarios").append(button);
}
byId("trace-view").addEventListener("change", (event) => {
  const side = event.currentTarget.value;
  renderTimeline(reportFor(side), side);
});
byId("trace-file").addEventListener("change", async (event) => {
  const input = event.currentTarget;
  const [file] = input.files;
  if (!file) return;
  const side = byId("target").value;
  input.disabled = true;
  try {
    if (file.size > 2_000_000) throw new Error("Choose a trace under 2 MB or use the CLI.");
    const content = await file.text();
    const trace = file.name.toLowerCase().endsWith(".jsonl") ? parsePiSession(content) : JSON.parse(content);
    evaluateTrace(trace);
    selection[side] = trace;
    selection.scenario = null;
    byId("trace-view").value = side;
    importStatus("Loaded " + side + " · " + trace.events.length + " events.");
    render();
  } catch (error) {
    importStatus(error.message, true);
  } finally {
    input.value = "";
    input.disabled = false;
  }
});
byId("export-trace").addEventListener("click", () => {
  const report = {
    baseline: { title: selection.baseline.title, ...reportFor("baseline") },
    candidate: { title: selection.candidate.title, ...reportFor("candidate") },
  };
  const file = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const link = element("a");
  link.href = URL.createObjectURL(file);
  link.download = "replay-comparison.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

render();
