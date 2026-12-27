import { afterEach, describe, expect, it, vi } from 'vitest';
import { userInputQuestion } from '../../src/protocol/user-input.ts';
import { subscribeToHarnessEvents } from '../../src/harness-events.ts';
import { emitEvent } from '../../src/rpc.ts';
import { notifyBeforeAgentEnd } from '../../src/extensions/index.ts';
import { setInternalMode, setAbortRequested } from '../../src/agent-state.ts';
import { setSearchSetupRuntime } from '../../src/search-setup.ts';
import { withInstructionScope } from '../../src/instruction-scope.ts';
vi.mock('../../src/rpc.ts', () => ({ emitEvent: vi.fn() }));
vi.mock('../../src/extensions/index.ts', () => ({ notifyBeforeAgentEnd: vi.fn(async () => true) }));
afterEach(() => { vi.clearAllMocks(); setInternalMode(false); setAbortRequested(false); setSearchSetupRuntime(undefined); });
function subscribe() {
  let listener: (event: any) => Promise<void>;
  subscribeToHarnessEvents({ subscribe: (callback: typeof listener) => { listener = callback; return () => {}; } } as any,
    { setStatus: vi.fn() } as any, {} as any);
  return (event: any) => listener(event);
}
describe('explicit user input boundary', () => {
  it('recognizes only a standalone nonempty marker outside quoted/code examples', () => {
    expect(userInputQuestion('请确认\n[ASK_USER]\n是否支付 12 USD？')).toBe('是否支付 12 USD？');
    for (const text of ['普通问题？', '[ASK_USER]', 'example [ASK_USER] text', '> [ASK_USER]\nexample', '```\n[ASK_USER]\nexample\n```']) expect(userInputQuestion(text)).toBeUndefined();
  });
  it('ends a Standard turn as waiting without completing delivery, while abort wins', async () => {
    const event = subscribe();
    const message = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '[ASK_USER]\n确认本次操作？' }] };
    await event({ type: 'agent_end', messages: [message] });
    expect(emitEvent).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'waiting_for_user' }));
    expect(notifyBeforeAgentEnd).not.toHaveBeenCalled();
    setAbortRequested(true);
    await event({ type: 'agent_end', messages: [message] });
    expect(emitEvent).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'cancelled' }));
  });
  it('does not classify an in-flight tool call or internal group as a terminal user wait', async () => {
    const event = subscribe(); setInternalMode(true);
    await event({ type: 'agent_end', messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '[ASK_USER]\nquestion' }] }] });
    expect(emitEvent).not.toHaveBeenCalledWith(expect.objectContaining({ reason: 'waiting_for_user' }));
  });
  it('opens search setup from a missing-config result only in main execution scopes', async () => {
    const requestSetup = vi.fn(); setSearchSetupRuntime({ requestSetup } as any);
    const event = subscribe();
    const result = { type: 'tool_result', toolName: 'web_search', details: { error: 'not_configured' } };
    for (const scope of ['planning', 'audit', 'sub_agent', 'isolated'] as const) await withInstructionScope(scope, () => event(result));
    expect(requestSetup).not.toHaveBeenCalled();
    await event(result); await withInstructionScope('long_task_group', () => event(result));
    expect(requestSetup).toHaveBeenCalledTimes(2);
    await event({ ...result, details: { error: '401' } });
    expect(requestSetup).toHaveBeenCalledTimes(2);
  });
});
