import type { AgentHarness } from '../vendor/agent/harness/agent-harness.ts';
import { getAutomationRuntime } from './runtime.ts';

/** Reused by main, rebuilt, and isolated sub-agent Harnesses; vendor stays untouched. */
export function registerAutomationToolGuard(harness: AgentHarness): void {
  harness.on('tool_call', event => getAutomationRuntime()?.guardToolCall(event.toolName, event.input));
}
