/**
 * Public API surface, for the Pi extension and for anyone embedding the loop.
 *
 *   import { runGate, runLoop, readStatus } from "ui-anything";
 */

export { runGate, formatGate, formatGateFeedback, readLastGate, CHECK_IDS } from "./gate/index.mjs";
export { runLoop } from "./loop.mjs";
export {
  ensureProject,
  readProject,
  readPlan,
  readStatus,
  readAudit,
  readBaseline,
  readTokens,
  appendLog,
  appendDecision,
} from "./protocol.mjs";
export { parsePlan, formatPlan, readyTasks, summarizePlan, taskBlock } from "./plan.mjs";
export { buildAudit, compareAudits, validateAudit } from "./audit.mjs";
export { detectStack, describeStack } from "./detect.mjs";
export { listAgents, getAgent, renderAgentFile } from "./agents/registry.mjs";
export { runAgent, resolveCli } from "./agents/run.mjs";
export { planSetup, applySetup, uninstallSetup } from "./setup.mjs";
export { uiPaths, PACKAGE_ROOT } from "./paths.mjs";
