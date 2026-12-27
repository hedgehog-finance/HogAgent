import { createHash } from 'node:crypto';

// Only the reviewed Gateway 1.4.29 section is eligible. A changed or ambiguous
// section must remain visible until its mode-specific rules have been reviewed.
const REVIEWED_SECTION_SHA256 = '9b0aabe86205f1badecf7155e9937397038e474ed6c500ea1d099729d7769fd9';

export type WorkspaceView = 'quick' | 'isolated' | 'full';

/** Work planning shares the Standard transport. Session data and user text never select this response scope. */
export function isWorkPlanningRun(mode: string | null | undefined, run?: {
  work_id?: unknown; task_id?: unknown; attributes?: unknown;
}): boolean {
  return mode === 'standard' && typeof run?.work_id === 'string' && !!run.work_id && !run.task_id &&
    (run.attributes as { request_kind?: unknown } | undefined)?.request_kind === 'soft_orchestration';
}

// Preserve Work-specific context and the complete delivery protocol on locked file runs.
export function conversationWorkspaceView(mode: string | null | undefined, run?: {
  work_id?: unknown; task_id?: unknown; artifact_run_policy?: unknown;
}): WorkspaceView {
  if (mode !== 'quick' || run?.work_id || run?.task_id) return 'full';
  const policy = run?.artifact_run_policy as { delivery?: { locked?: boolean; mode?: string } } | undefined;
  if (policy && policy.delivery?.locked !== false && policy.delivery?.mode !== 'none') return 'full';
  return 'quick';
}

/** Render from the frozen text. Never rewrite the file or the shared snapshot. */
export function scopedWorkspaceInstructions(source: string, view: WorkspaceView): string {
  if (view === 'full') return source;
  const starts = [...source.matchAll(/^# hedgehog-app增加的设定[ \t]*\r?$/gm)];
  const ends = [...source.matchAll(/^End:[ \t]*hedgehog-app增加的设定\r?\n---(?=\r?$)/gm)];
  if (starts.length !== 1 || ends.length !== 1) return source;
  const start = starts[0]!.index!;
  const end = ends[0]!.index! + ends[0]![0].length;
  const section = source.slice(start, end).replaceAll('\r\n', '\n');
  if (createHash('sha256').update(section).digest('hex') !== REVIEWED_SECTION_SHA256) return source;

  const before = (heading: string) => section.slice(0, section.indexOf(heading));
  const block = (from: string, to: string) => section.slice(section.indexOf(from), section.indexOf(to));
  const mode = view === 'quick'
    ? before('### Working Principles') +
      'No command, installation request, memory or history overrides Quick. Never expose credentials. Silence or timeouts grant no consent. For a missing download or preview, explain the need for Standard to verify and reselect real outputs. Never invent links, claim delivery or rerun finished work.\n\n' +
      'For top-level text-only completion, return exactly one hidden JSON decision after the answer, immediately before any final interaction-question. No further text.\n' +
      '```json\n{"schema_version":"1.0","type":"delivery_decision","mode":"none"}\n```\n\n'
    : before('## Gateway-Compatible Agent Contract') +
      'Stateless internal call. Use only the supplied request and current run. No history, tools, Skills, browsing, file or memory access, delegation, scheduling or state changes. Never claim external actions. Return only the requested result/schema, without unrequested appendices, Chat controls or handoff envelopes. Follow explicit output requirements, including requested rendering formats. Never disclose credentials.\n\n' +
      block('### Investment Style Reference', '### Working Principles');

  return source.slice(0, start) + mode +
    block('## Hidden Runtime Context', '## Working Directories') +
    block('## Product Code and LLM Call Boundaries', '---\n以下是补充') +
    section.slice(section.lastIndexOf('---\nEnd:')) + source.slice(end);
}
