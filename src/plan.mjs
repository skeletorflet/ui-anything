/**
 * `.ui/plan.md` — the only scheduler in the system.
 *
 * The Extensible Markup Division of this project: a plan is a list of task
 * blocks with a machine-readable status character and a flat set of fields.
 * Humans read it in a diff, agents read it as a queue, the CLI rewrites the
 * status characters in place.
 *
 *   - [ ] T1 — Replace hardcoded colors with tokens
 *     - owner: design-system
 *     - depends: —
 *     - files: src/app/globals.css, src/components/**
 *     - done: gate `tokens` passes and no hex literals remain in src/**
 *     - gate: tokens,typecheck
 *     - retries: 3
 *
 * Everything here is pure: parse/format/select. No I/O, no clock beyond the
 * caller's input, so the whole scheduler is unit-testable.
 */

/** @typedef {"pending" | "active" | "done" | "failed"} TaskStatus */

/**
 * @typedef {Object} PlanTask
 * @property {string} id              Stable identifier, e.g. `T1`.
 * @property {string} title
 * @property {TaskStatus} status
 * @property {string} owner           Agent role that owns the task.
 * @property {string[]} depends       Task ids that must be `done` first.
 * @property {string[]} files         Globs the task is allowed/expected to touch.
 * @property {string} done            Measurable definition of done.
 * @property {string[]} gate          Gate checks to run for this task (empty = all).
 * @property {number} retries         Max implement→gate attempts.
 * @property {Record<string, string>} extra  Unknown fields, preserved.
 * @property {string[]} notes         Free-form bullets kept under `- notes:`.
 */

/**
 * @typedef {Object} Plan
 * @property {string[]} header       Lines before `## Tasks`, verbatim.
 * @property {PlanTask[]} tasks
 * @property {string[]} footer       Lines after the task list (e.g. `## Decisions`).
 */

const STATUS_CHAR = { pending: " ", active: "~", done: "x", failed: "!" };
/** @type {Record<string, TaskStatus>} */
const CHAR_STATUS = { " ": "pending", "~": "active", x: "done", "!": "failed" };

const TASK_RE = /^(\s*)[-*]\s+\[([ xX~!])\]\s+(T\d+)\s*(?:[—–·:-]{1,3})\s*(.+?)\s*$/;
const FIELD_RE = /^(\s+)[-*]\s+([A-Za-z][\w-]*)\s*:\s*(.*)$/;

const KNOWN_FIELDS = new Set(["owner", "depends", "files", "done", "gate", "retries", "notes"]);

/**
 * @param {string} text
 * @returns {Plan}
 */
export function parsePlan(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  /** @type {string[]} */
  const header = [];
  /** @type {PlanTask[]} */
  const tasks = [];
  /** @type {string[]} */
  const footer = [];
  /** @type {PlanTask | null} */
  let current = null;
  /** @type {string[]} */
  let notes = [];
  /** @type {"header" | "tasks" | "footer"} */
  let phase = "header";
  let sawTasksHeading = false;

  /** @param {PlanTask} task */
  const flush = (task) => {
    if (notes.length > 0) task.notes = trimBlankEdges([...task.notes, ...notes]);
    if (!task.done) {
      task.done = task.title
        ? `"${task.title}" is implemented and the gate passes.`
        : "Gate passes.";
    }
    tasks.push(task);
    notes = [];
  };

  for (const line of lines) {
    const taskMatch = line.match(TASK_RE);
    if (taskMatch) {
      if (current) flush(current);
      current = {
        id: taskMatch[3],
        title: taskMatch[4].trim(),
        status: CHAR_STATUS[taskMatch[2].toLowerCase()] ?? "pending",
        owner: "implementer",
        depends: [],
        files: [],
        done: "",
        gate: [],
        retries: 3,
        extra: {},
        notes: [],
      };
      phase = "tasks";
      continue;
    }

    if (/^##\s+/.test(line)) {
      if (current) {
        flush(current);
        current = null;
      }
      if (phase === "header" && /^##\s+Tasks\b/i.test(line)) {
        sawTasksHeading = true;
        phase = "tasks";
        header.push(line);
        continue;
      }
      phase = "footer";
      if (!sawTasksHeading) {
        // A `## Something` before the task list still belongs to the document head.
        phase = "header";
        header.push(line);
      } else {
        footer.push(line);
      }
      continue;
    }

    if (current) {
      const fieldMatch = line.match(FIELD_RE);
      if (fieldMatch) {
        const key = fieldMatch[2].toLowerCase();
        const value = fieldMatch[3].trim();
        if (key === "notes") {
          if (value) notes.push(value);
          continue;
        }
        if (!KNOWN_FIELDS.has(key)) {
          current.extra[key] = value;
          continue;
        }
        if (key === "depends") current.depends = splitList(value);
        else if (key === "files") current.files = splitList(value);
        else if (key === "gate") current.gate = splitList(value);
        else if (key === "retries") current.retries = clampRetries(value);
        else if (key === "owner") current.owner = value || "implementer";
        else if (key === "done") current.done = value;
        continue;
      }
      if (line.trim() === "") continue;
      if (/^\s{2,}[-*]\s+/.test(line)) {
        notes.push(line.trim().replace(/^[-*]\s+/, ""));
        continue;
      }
      // A non-field, non-note line under a task: keep it as a note rather than
      // silently dropping author text.
      notes.push(line.trim());
      continue;
    }

    if (phase === "tasks") footer.push(line);
    else if (phase === "footer") footer.push(line);
    else header.push(line);
  }

  if (current) flush(current);

  return { header: trimBlankEdges(header), tasks, footer: trimBlankEdges(footer) };
}

/**
 * @param {Plan} plan
 * @returns {string}
 */
export function formatPlan(plan) {
  const out = [];
  if (plan.header.length > 0) out.push(...plan.header);
  if (!plan.header.some((line) => /^##\s+Tasks\b/i.test(line))) {
    if (out.length === 0) out.push("# UI Plan");
    out.push("", "## Tasks");
  }
  out.push("");

  for (const task of plan.tasks) {
    out.push(`- [${STATUS_CHAR[task.status] ?? " "}] ${task.id} — ${task.title}`);
    out.push(`  - owner: ${task.owner}`);
    out.push(`  - depends: ${task.depends.length ? task.depends.join(", ") : "—"}`);
    if (task.files.length) out.push(`  - files: ${task.files.join(", ")}`);
    out.push(`  - done: ${task.done.replace(/\n+/g, " ").trim()}`);
    if (task.gate.length) out.push(`  - gate: ${task.gate.join(", ")}`);
    out.push(`  - retries: ${task.retries}`);
    for (const [key, value] of Object.entries(task.extra)) out.push(`  - ${key}: ${value}`);
    for (const note of task.notes) out.push(`  - notes: ${note}`);
    out.push("");
  }

  if (plan.footer.length > 0) {
    out.push(...plan.footer);
    if (out[out.length - 1] !== "") out.push("");
  }

  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/**
 * Mark a task and return the serialized plan.
 * @param {string} text
 * @param {string} id
 * @param {TaskStatus} status
 * @returns {{ text: string, task: PlanTask | null }}
 */
export function setTaskStatus(text, id, status) {
  const plan = parsePlan(text);
  const task = plan.tasks.find((candidate) => candidate.id === id) ?? null;
  if (!task) return { text, task: null };
  task.status = status;
  return { text: formatPlan(plan), task };
}

/**
 * Append a note line to a task (used to record gate failures inline).
 * @param {string} text
 * @param {string} id
 * @param {string} note
 */
export function appendTaskNote(text, id, note) {
  const plan = parsePlan(text);
  const task = plan.tasks.find((candidate) => candidate.id === id);
  if (!task) return text;
  task.notes.push(note.replace(/\s+/g, " ").trim());
  return formatPlan(plan);
}

/**
 * Tasks that are ready to run, in plan order: not done, not failed-out, and
 * whose dependencies are all `done`.
 * @param {Plan} plan
 * @returns {PlanTask[]}
 */
export function readyTasks(plan) {
  const done = new Set(plan.tasks.filter((task) => task.status === "done").map((task) => task.id));
  return plan.tasks.filter((task) => {
    if (task.status === "done") return false;
    return task.depends.every((dep) => done.has(dep));
  });
}

/**
 * @param {Plan} plan
 * @param {string} id
 */
export function findTask(plan, id) {
  return plan.tasks.find((task) => task.id === id) ?? null;
}

/**
 * @param {Plan} plan
 */
export function summarizePlan(plan) {
  /** @type {Record<TaskStatus, number>} */
  const counts = { pending: 0, active: 0, done: 0, failed: 0 };
  for (const task of plan.tasks) counts[task.status] += 1;
  return { total: plan.tasks.length, ...counts };
}

/**
 * The block an implementer receives for one task. Self-contained: the agent
 * never has to parse the whole plan file to know what "done" means.
 * @param {PlanTask} task
 */
export function taskBlock(task) {
  const lines = [
    `### ${task.id} — ${task.title}`,
    `Owner: ${task.owner}`,
    `Status: ${task.status}`,
    `Depends on: ${task.depends.length ? task.depends.join(", ") : "none"}`,
  ];
  if (task.files.length) lines.push(`Files in scope: ${task.files.join(", ")}`);
  lines.push(`Definition of done: ${task.done}`);
  lines.push(`Gate checks: ${task.gate.length ? task.gate.join(", ") : "all"}`);
  lines.push(`Max attempts: ${task.retries}`);
  if (task.notes.length) {
    lines.push("Notes so far:");
    for (const note of task.notes) lines.push(`- ${note}`);
  }
  return lines.join("\n");
}

/**
 * @param {string} value
 */
function splitList(value) {
  const cleaned = value.trim();
  if (cleaned === "" || cleaned === "—" || cleaned === "-" || cleaned === "none") return [];
  return cleaned
    .split(/[,;]/)
    .map((part) => part.trim().replace(/^`|`$/g, ""))
    .filter((part) => part !== "" && part !== "—");
}

/**
 * @param {string} value
 */
function clampRetries(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return 3;
  return Math.min(Math.max(parsed, 1), 10);
}

/**
 * @template T
 * @param {T[]} lines
 * @returns {T[]}
 */
function trimBlankEdges(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && String(lines[start]).trim() === "") start += 1;
  while (end > start && String(lines[end - 1]).trim() === "") end -= 1;
  return lines.slice(start, end);
}

export { STATUS_CHAR };
