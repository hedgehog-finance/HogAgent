import { getAutomationRuntime } from '../automation/runtime.ts';
import type { AutomationReply } from '../automation/types.ts';
import { emitEvent } from '../rpc.ts';
import type { RpcCommand } from '../utils/types.ts';

export function createAutomationHandlers() {
  const respond = async (command: RpcCommand, admission: boolean): Promise<void> => {
    try {
      const runtime = getAutomationRuntime();
      if (!runtime) throw new Error('Automation runtime is unavailable');
      const fields = admission ? ['requestId', 'sessionId', 'runId', 'taskId'] : ['requestId', 'sessionId', 'runId'];
      if (fields.some(key => typeof command[key] !== 'string' || !String(command[key]).trim())) throw new Error('Invalid automation response identity');
      if (admission) {
        runtime.admit(command as unknown as { requestId: string; sessionId: string; runId: string; taskId: string }, command._automation_host === true);
        emitEvent({ type: 'automation_admitted_ack', request_id: command.request_id, requestId: command.requestId });
      } else {
        if (!Number.isSafeInteger(command.revision) || !['approve', 'reject'].includes(String(command.decision))) throw new Error('Invalid interaction response');
        runtime.respond(command as unknown as AutomationReply, command._automation_human === true);
      }
    } catch (error) {
      emitEvent({ type: 'error', command_type: command.type, request_id: command.request_id, error: error instanceof Error ? error.message : String(error) });
    }
  };
  return {
    onRespondInteraction: (command: RpcCommand) => respond(command, false),
    onAutomationAdmitted: (command: RpcCommand) => respond(command, true),
  };
}
