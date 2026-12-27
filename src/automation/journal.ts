import { mkdirSync, readFileSync, writeFileSync, renameSync, lstatSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AutomationAction, AutomationInteraction, AutomationOwner, AutomationPaymentState } from './types.ts';

export interface AutomationJournalState {
  schemaVersion: 1;
  sessionId: string;
  actions: AutomationAction[];
  interactions: AutomationInteraction[];
  payment?: AutomationPaymentState;
  paymentObservation?: { serverName: string; args: Record<string, unknown>; target: string };
}

/** A recovery log is evidence, never a source of restored approval authority. */
export class AutomationJournal {
  readonly path: string;
  private readonly owner: AutomationOwner;
  constructor(owner: AutomationOwner) {
    this.owner = owner;
    this.path = join(owner.sessionTaskDir, '.hedgehog', 'automation.json');
  }
  private validateDirectory(create: boolean): void {
    if (create) mkdirSync(this.owner.sessionTaskDir, { recursive: true });
    const root = realpathSync(this.owner.sessionTaskDir);
    const control = join(root, '.hedgehog');
    if (create) mkdirSync(control, { recursive: true, mode: 0o700 });
    const child = relative(root, realpathSync(control));
    if (lstatSync(control).isSymbolicLink() || !child || isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) throw new Error('Automation control directory is outside the Session');
  }
  read(): AutomationJournalState {
    const empty = (): AutomationJournalState => ({ schemaVersion: 1, sessionId: this.owner.sessionId, actions: [], interactions: [] });
    try { lstatSync(join(this.owner.sessionTaskDir, '.hedgehog')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
      throw error;
    }
    // Validate the control directory even if the journal itself is missing.
    // A dangling or redirected control link is not a new Session either.
    this.validateDirectory(false);
    // existsSync follows links: a dangling journal link must not erase the
    // payment/recovery boundary by masquerading as an unused Session.
    let entry;
    try { entry = lstatSync(this.path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
      throw error;
    }
    if (entry.isSymbolicLink()) throw new Error('Automation journal may not be a symbolic link');
    const state = JSON.parse(readFileSync(this.path, 'utf8')) as AutomationJournalState;
    if (state.schemaVersion !== 1 || state.sessionId !== this.owner.sessionId || !Array.isArray(state.actions) || !Array.isArray(state.interactions)) throw new Error('Invalid automation recovery journal');
    return state;
  }
  update(change: (state: AutomationJournalState) => void): AutomationJournalState {
    this.validateDirectory(true);
    const state = this.read();
    change(state);
    state.actions = state.actions.slice(-200);
    state.interactions = state.interactions.slice(-50);
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, this.path);
    return state;
  }
  record(action: AutomationAction): void {
    this.update(state => {
      const index = state.actions.findIndex(item => item.actionId === action.actionId);
      if (index < 0) state.actions.push(action); else state.actions[index] = action;
    });
  }
}
