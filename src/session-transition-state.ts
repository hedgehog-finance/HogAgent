/** Process-wide boundary for cancellation settlement and session publication. */

let activeSessionTransitions = 0;

export function beginSessionTransition(): void {
  activeSessionTransitions++;
}

export function endSessionTransition(): void {
  activeSessionTransitions = Math.max(0, activeSessionTransitions - 1);
}

export function isSessionTransitionInProgress(): boolean {
  return activeSessionTransitions > 0;
}

// Immediate abort commands bypass the RPC FIFO. Session publication must wait
// for their extension cleanup as well as the main Harness becoming idle.
const pendingAborts = new Set<Promise<void>>();

export function beginSessionAbort(): { settled: Promise<void>; settle: () => void } {
  let resolve!: () => void;
  const settled = new Promise<void>(done => { resolve = done; });
  pendingAborts.add(settled);
  return { settled, settle: () => { pendingAborts.delete(settled); resolve(); } };
}

export async function withSessionTransition<T>(operation: () => T | Promise<T>): Promise<T> {
  beginSessionTransition();
  try {
    while (pendingAborts.size) await Promise.all([...pendingAborts]);
    return await operation();
  } finally {
    endSessionTransition();
  }
}
