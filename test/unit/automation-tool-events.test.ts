import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Type } from '@sinclair/typebox';
import { AgentHarness } from '../../src/vendor/agent/harness/agent-harness.ts';
import { NodeExecutionEnv } from '../../src/vendor/agent/harness/env/nodejs.ts';
import { Session } from '../../src/vendor/agent/harness/session/session.ts';
import { InMemorySessionStorage } from '../../src/vendor/agent/harness/session/memory-storage.ts';
import { registerApiProvider, unregisterApiProviders } from '../../src/vendor/ai/api-registry.ts';
import { AssistantMessageEventStream } from '../../src/vendor/ai/utils/event-stream.ts';
import type { AssistantMessage, ToolCall } from '../../src/vendor/ai/types.ts';
import type { AgentTool } from '../../src/vendor/agent/types.ts';
import { redactSensitiveData, subscribeToHarnessEvents } from '../../src/harness-events.ts';
import { createReadTool } from '../../src/tools/builtin-tools.ts';
import { createActivityLogger } from '../../src/utils/activity-logger.ts';
import { emitEvent } from '../../src/rpc.ts';
import type { HogAgentConfig } from '../../src/utils/types.ts';

vi.mock('../../src/rpc.ts', () => ({ emitEvent: vi.fn() }));
vi.mock('../../src/extensions/index.ts', () => ({ notifyBeforeAgentEnd: vi.fn(async () => {}) }));

describe('managed automation tool telemetry', () => {
  it('masks the value after a line break in numbered read output without masking the line number', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hog-numbered-read-'));
    try {
      const json = ['{"password":', '', '  "fixture-private",', '"count": 42,', '"api_key"', '  :', '  123456,',
        '"credentials":', '  {"account":"fixture-account"},', '"label": "visible"}'].join('\r\n');
      writeFileSync(join(root, 'demo.json'), json);
      const result = await createReadTool(root).execute('read', { path: 'demo.json' });
      const original = result.content[0];
      if (original?.type !== 'text') throw new Error('Expected numbered file text');
      const masked = redactSensitiveData(original.text);
      expect(masked).not.toMatch(/fixture-private|fixture-account|123456/);
      expect(masked).toContain('3│  "fi****te"');
      expect(masked).toContain('4│"count": 42');
      expect(masked).toContain('7│  "12****56"');
      expect(masked).toContain('9│  "****"');
      expect(masked).toContain('10│"label": "visible"');
      expect(original.text).toContain('fixture-private');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('masks escaped JSON payloads in numbered JSONL without changing the file or public values', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hog-jsonl-read-'));
    try {
      const data = { label: '显示 "原文"', api_key: 'fixture-private', count: 12 };
      const line = JSON.stringify({ type: 'text', text: JSON.stringify(data), password: 'another-private' });
      writeFileSync(join(root, 'demo.jsonl'), line);
      const result = await createReadTool(root).execute('read', { path: 'demo.jsonl' });
      const original = result.content[0];
      if (original?.type !== 'text') throw new Error('Expected numbered file text');
      const masked = String(redactSensitiveData(original.text));
      const row = JSON.parse(masked.split('1│')[1]!);
      expect(JSON.parse(row.text)).toEqual({ ...data, api_key: 'fi****te' });
      expect(row.password).toBe('an****te');
      expect(original.text).toContain(line);
      expect(readFileSync(join(root, 'demo.jsonl'), 'utf8')).toBe(line);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('masks non-string credentials in JSON tool text and keeps ordinary values intact', () => {
    const result = { count: 42, password: 813526, credentials: { login: 'private-user' }, values: [true, false] };
    expect(JSON.parse(String(redactSensitiveData(JSON.stringify(result))))).toEqual({
      count: 42, password: '81****26', credentials: expect.any(String), values: [true, false],
    });
    expect(redactSensitiveData('response {"password":813526,"count":42}')).toBe('response {"password":"81****26","count":42}');
  });

  it('masks unfinished quoted fields through the line end and preserves later public text', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hog-partial-read-'));
    try {
      const line = '{"access_token":"unfinished-private';
      writeFileSync(join(root, 'progress.jsonl'), line + '\r\n{"count":42}');
      const original = (await createReadTool(root).execute('read', { path: 'progress.jsonl' })).content[0];
      if (original?.type !== 'text') throw new Error('Expected numbered file text');
      const masked = redactSensitiveData(original.text);
      expect(masked).not.toContain('unfinished-private');
      expect(masked).toContain('1│{"access_token":"****"');
      expect(masked).toContain('2│{"count":42}');
      expect(original.text).toContain(line);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('masks an interrupted JSONL string containing a nested sensitive field', () => {
    const prefix = JSON.stringify({ text: '{"count":42,"token":"unfinished-private' }).slice(0, -2);
    for (const ending of ['', '\\', '\\u0', '\\"']) {
      const source = '1│' + prefix + ending + '\r\n2│{"label":"public"}';
      const masked = String(redactSensitiveData(source));
      expect(masked).not.toContain('unfinished-private');
      expect(masked).toContain('count\\":42');
      expect(masked).toContain('****');
      expect(masked).toContain('\r\n2│{"label":"public"}');
    }
    const publicLine = JSON.stringify({ text: '{"count":42,"label":"public' }).slice(0, -2);
    expect(redactSensitiveData(publicLine)).toBe(publicLine);
  });

  it('hides fragmented inputs and media from real Harness events/logs while preserving execution and model context', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hog-automation-events-'));
    const inputSecret = 'secret-entered-in-text-field';
    const outputSecret = 'private-page-content';
    const screenshot = Buffer.from('sensitive-screenshot-body-fixture').toString('base64');
    const image = { type: 'image' as const, mimeType: 'image/png', data: screenshot };
    const calls: ToolCall[] = [
      { type: 'toolCall', id: 'meta', name: 'mcp_call_tool', arguments: { arguments: { text: inputSecret }, tool: 'type_text', server: 'hogagent-cua' } },
      { type: 'toolCall', id: 'direct', name: 'mcp__hogagent_playwright__browser_type', arguments: { text: inputSecret } },
      { type: 'toolCall', id: 'ordinary', name: 'read_fixture', arguments: { path: 'ordinary-file', access_token: 'fragmented-value' } },
      { type: 'toolCall', id: 'progress', name: 'query_fixture', arguments: {} },
      { type: 'toolCall', id: 'failed', name: 'fail_fixture', arguments: {} },
    ];
    let turn = 0;
    const contexts: string[] = [];
    const stream = (_model: unknown, context: unknown) => {
      contexts.push(JSON.stringify(context));
      const first = turn++ === 0;
      const response = new AssistantMessageEventStream();
      const message: AssistantMessage = { role: 'assistant', content: first ? calls : [{ type: 'text', text: 'Finished' }], api: 'openai-completions', provider: 'event-fixture', model: 'fixture', stopReason: first ? 'toolUse' : 'stop', timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
      queueMicrotask(() => {
        response.push({ type: 'start', partial: message });
        if (first) for (const [contentIndex, toolCall] of calls.entries()) {
          response.push({ type: 'toolcall_start', contentIndex, partial: message });
          // The secret fragment precedes the server key on the generic MCP path.
          const fragments = toolCall.id === 'meta' ? ['{"arguments":{"text":"', inputSecret, '"},"tool":"type_text","server":"hogagent-cua"}']
            : toolCall.id === 'ordinary' ? ['{"path":"ordinary-file","access_token":"', 'fragmented-value', '"}']
            : [JSON.stringify(toolCall.arguments)];
          for (const delta of fragments) response.push({ type: 'toolcall_delta', contentIndex, delta, partial: message });
          response.push({ type: 'toolcall_end', contentIndex, toolCall, partial: message });
        }
        response.push({ type: 'done', reason: first ? 'toolUse' : 'stop', message });
      });
      return response;
    };
    registerApiProvider({ api: 'openai-completions', stream, streamSimple: stream }, 'automation-event-fixture');
    const received: unknown[] = [];
    const tools: AgentTool[] = calls.map(call => ({ name: call.name, label: call.name, description: 'Fixture', parameters: Type.Record(Type.String(), Type.Unknown()),
      execute: async (_id, args, _signal, update) => {
        received.push(args);
        if (call.id === 'failed') throw new Error('fixture failure');
        if (call.id === 'progress') {
          update?.({ content: [{ type: 'text', text: 'loading {"token":"unfinished-private' }], details: undefined });
          update?.({ content: [{ type: 'text', text: 'loading {"token":"progress-private"}' }], details: undefined });
          return { content: [{ type: 'text', text: '{"token":"unfinished-private' }], details: { internal: 'fixture-only-detail' } };
        }
        const result = call.id === 'ordinary' ? { content: [{ type: 'text' as const, text: '{"token":"private-credential"}' }], details: undefined }
          : { content: [image, { type: 'text' as const, text: outputSecret }], details: { privateText: outputSecret } };
        if (call.id !== 'ordinary') update?.(result);
        return result;
      } }));
    const session = new Session(new InMemorySessionStorage());
    const harness = new AgentHarness({ env: new NodeExecutionEnv({ cwd: root }), session, tools, systemPrompt: 'Fixture',
      model: { id: 'fixture', name: 'Fixture', api: 'openai-completions', provider: 'event-fixture', baseUrl: 'https://fixture.invalid', input: ['text', 'image'], reasoning: false, contextWindow: 100_000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }, getApiKeyAndHeaders: async () => ({ apiKey: 'fixture' }) });
    const logPath = join(root, 'activity.log');
    const logger = createActivityLogger(logPath); logger.init('fixture', 'Exercise tool telemetry');
    const unsubscribe = subscribeToHarnessEvents(harness, logger, {} as HogAgentConfig);
    try {
      vi.mocked(emitEvent).mockClear();
      await harness.prompt('Execute fixture tools');
      const events = vi.mocked(emitEvent).mock.calls.map(([event]) => event);
      const activity = readFileSync(logPath, 'utf8');
      const telemetry = JSON.stringify(events) + activity;
      expect(telemetry).not.toContain(inputSecret);
      expect(telemetry).not.toContain(outputSecret);
      expect(telemetry).not.toContain(screenshot.slice(0, 12));
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_execution_start', tool_call_id: 'meta', args: { server: 'hogagent-cua', tool: 'type_text' }, redacted: true }));
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_execution_update', tool_call_id: 'direct', output: { status: 'running', content_types: ['image', 'text'] } }));
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_call_stream', phase: 'delta', redacted: true, delta: '' }));
      for (const id of ['ordinary', 'progress', 'failed']) {
        const end = events.find(event => event.type === 'tool_execution_end' && event.tool_call_id === id);
        expect(end).toMatchObject({ is_error: id === 'failed' });
        expect(end).not.toHaveProperty('output');
      }
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_execution_update', tool_call_id: 'progress',
        output: { content: [{ type: 'text', text: 'loading {"token":"pr****te"}' }] } }));
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_execution_update', tool_call_id: 'progress',
        output: { content: [{ type: 'text', text: 'loading {"token":"****"' }] } }));
      expect(telemetry).not.toMatch(/unfinished-private|progress-private|fixture-only-detail/);
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_execution_end', tool_call_id: 'meta',
        redacted: true, output: { status: 'completed', content_types: ['image', 'text'] } }));
      expect(events).toContainEqual(expect.objectContaining({ type: 'tool_call_stream', phase: 'delta', tool_call_id: 'ordinary',
        delta: expect.stringContaining('fr****ue') }));
      expect(telemetry).toContain('ordinary-file');
      expect(telemetry).not.toContain('fragmented-value');
      expect(telemetry).toContain('fr****ue');
      expect(JSON.stringify(received)).toContain('fragmented-value');
      expect(telemetry).not.toContain('private-credential');
      expect(activity).toContain('pr****al');
      expect(JSON.stringify(events)).not.toContain('pr****al');
      expect(contexts[1]).toContain('private-credential');
      expect(contexts[1]).toContain('unfinished-private');
      expect(JSON.stringify(received)).toContain(inputSecret);
      expect(contexts[1]).toContain(inputSecret);
      expect(contexts[1]).toContain(screenshot);
      expect(JSON.stringify((await session.buildContext()).messages)).toContain(screenshot);
    } finally {
      unsubscribe(); logger.close(); unregisterApiProviders('automation-event-fixture'); rmSync(root, { recursive: true, force: true });
    }
  });
});
