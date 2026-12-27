import { randomUUID } from 'node:crypto';
import type { RpcEvent } from './utils/types.ts';
import { getProviderName, hasSearchConfig } from './tools/web-search.ts';

export interface SearchSetupSnapshot {
  provider: string;
  configured: boolean;
  setupRequest?: { requestId: string; sessionId: string; runId: string };
}
export class SearchSetupRuntime {
  private request?: SearchSetupSnapshot['setupRequest'];
  private readonly owner: () => { sessionId: string; runId: string };
  private readonly emit: (event: RpcEvent) => void;
  constructor(owner: () => { sessionId: string; runId: string }, emit: (event: RpcEvent) => void) { this.owner = owner; this.emit = emit; }
  snapshot(): SearchSetupSnapshot {
    const owner = this.owner();
    // The tool turn finishes before the user configures search. Keep its request
    // while the Session is idle; startRun explicitly revokes it before new work.
    const request = this.request?.sessionId === owner.sessionId && (!owner.runId || this.request.runId === owner.runId) ? this.request : undefined;
    return { provider: getProviderName(), configured: hasSearchConfig(), ...(request ? { setupRequest: request } : {}) };
  }
  notify(): void {
    const owner = this.owner();
    const search = this.snapshot();
    this.emit({ type: 'search_setup_status', session_id: owner.sessionId, run_id: search.setupRequest?.runId ?? owner.runId, search });
  }
  startRun(): void { const hadRequest = Boolean(this.request); this.request = undefined; if (hadRequest) this.notify(); }
  requestSetup(): void {
    const owner = this.owner();
    if (!hasSearchConfig() && owner.sessionId && owner.runId && !this.snapshot().setupRequest) {
      this.request = { ...owner, requestId: randomUUID() }; this.notify();
    }
  }

}
let runtime: SearchSetupRuntime | undefined;
export const setSearchSetupRuntime = (value: SearchSetupRuntime | undefined) => { runtime = value; };
export const getSearchSetupRuntime = () => runtime;
