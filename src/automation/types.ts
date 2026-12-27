import type { ImageContent, Model } from '../vendor/ai/base.ts';
import type { RpcEvent } from '../utils/types.ts';

export const MANAGED_AUTOMATION_SERVERS = ['hogagent-cua', 'hogagent-playwright'] as const;
export type AutomationServer = typeof MANAGED_AUTOMATION_SERVERS[number];
export type AutomationStatus = 'disabled' | 'not_installed' | 'installing' | 'available' | 'permission_required' | 'unavailable' | 'error';
export interface AutomationAvailability { status: AutomationStatus; reason?: string }
export interface PaymentTransaction {
  recipient: string | null;
  amount: string | null;
  currency: string | null;
  orderId?: string;
  description: string;
}
export interface AutomationInteraction {
  kind: 'payment';
  requestId: string;
  revision: number;
  sessionId: string;
  runId: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
  title: string;
  transaction: PaymentTransaction;
  createdAt: string;
  expiresAt: string;
}
export interface AutomationReply {
  requestId: string;
  revision: number;
  sessionId: string;
  runId: string;
  decision: 'approve' | 'reject';
}
export interface AutomationOwner {
  sessionId: string;
  runId: string;
  sessionTaskDir: string;
  workId?: string;
  taskId?: string;
  managed?: boolean;
  recovery?: boolean;
  mode?: 'standard' | 'long_task' | 'quick';
  gatewayManaged?: boolean;
}
export interface AutomationInvocation {
  /** Host-only observation hint; never sent as a native tool argument. */
  refreshReferences?: boolean;
  /** Host-only recovery hint. Absence evidence cannot authorize a new action. */
  allowMissingTarget?: boolean;
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
}
export interface AutomationObservation {
  /** Process-local MCP connection identity; never restored as payment authority. */
  connectionId?: string;
  text: string;
  images?: ImageContent[];
  /** Driver-native identity; a URL or title alone must not establish handoff. */
  target?: string;
  /** Original window is absent from a fresh, successful native window listing. */
  targetMissing?: boolean;
}
export interface AutomationAction {
  actionId: string;
  sessionId: string;
  runId: string;
  serverName: string;
  toolName: string;
  argumentsHash: string;
  target?: string;
  observationHash?: string;
  status: 'prepared' | 'dispatched' | 'observed' | 'unknown' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}
export interface AutomationPaymentState {
  state: 'active' | 'awaiting_confirmation' | 'unknown' | 'completed' | 'cancelled';
  sessionId: string;
  runId: string;
  description: string;
}
export interface AutomationSnapshot {
  setup?: {
    host: string;
    platform: string;
    consentVersion: string;
    steps: string[];
    canRequestPermissions: boolean;
  };
  setupRequest?: { requestId: string; sessionId: string; runId: string; target: 'desktop' | 'browser' };
  enabled: boolean;
  preferred: 'cua';
  paymentPolicy: 'conversation';
  /** Effective managed Playwright mode; absent on older runtimes. */
  headless?: boolean;
  desktop: AutomationAvailability;
  browser: AutomationAvailability;
  installation: { status: AutomationStatus; progress?: string; error?: string };
  pending: AutomationInteraction[];
  payment?: AutomationPaymentState;
  recovery?: { status: 'observation_required' | 'outcome_unverified'; actionId: string; reason: string };
}
export interface AutomationInvocationTicket { actionId: string; owner: AutomationOwner; signal: AbortSignal; readOnly: boolean; connectionId?: string; release: () => Promise<void> }
export interface AutomationRuntimeDependencies {
  getOwner: () => AutomationOwner;
  getModel: () => Model<any>;
  emitEvent: (event: RpcEvent) => void;
  lockDirectory: string;
  /** Host-owned persisted switch; omitted in isolated tests. */
  isEnabled?: () => boolean;
  onHandoff?: () => void;
  onPrepared?: (owner: AutomationOwner, action: AutomationAction) => void | Promise<void>;
}
/** The MCP manager must implement this with an exact read-tool allowlist. */
export type AutomationObserver = (invocation: AutomationInvocation, signal: AbortSignal) => Promise<AutomationObservation>;
