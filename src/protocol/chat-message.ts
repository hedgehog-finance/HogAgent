// GENERATED from contracts/chat-message.ts. Do not edit.
/** Ordered, serializable display content. `content` remains the legacy text surface. */
export type ChatMessagePart =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'toolCall'; id?: string; name: string; arguments?: unknown; status?: string }
  | { type: 'toolResult'; toolCallId?: string; name?: string; output?: unknown; status?: string; isError?: boolean };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;

/** Both native history and structured stream messages enter through this function. */
export function normalizeChatMessageParts(value: unknown): ChatMessagePart[] {
  const message = record(value);
  if (Array.isArray(message.parts)) return processTypedText(normalizeBlocks(message.parts), message.type);
  if (message.role === 'toolResult' || message.role === 'tool') return [{
    type: 'toolResult', toolCallId: string(message.toolCallId ?? message.tool_call_id),
    name: string(message.toolName ?? message.tool_name ?? message.name),
    output: message.output ?? message.content,
    status: string(message.status) ?? (message.isError === true || message.is_error === true ? 'failed' : 'completed'),
    isError: message.isError === true || message.is_error === true,
  }];
  const parts: ChatMessagePart[] = Array.isArray(message.content) ? normalizeBlocks(message.content)
    : typeof message.content === 'string' && message.content ? [message.type === 'thinking'
      ? { type: 'thinking', thinking: message.content } : { type: 'text', text: message.content }] : [];
  // Older adapters expose calls alongside their plain-text content.
  if (Array.isArray(message.tool_calls)) for (const value of message.tool_calls) {
    const call = record(value);
    parts.push({ type: 'toolCall', id: string(call.id), name: string(call.name) ?? '工具调用', arguments: call.arguments });
    if (call.result !== undefined) parts.push({ type: 'toolResult', toolCallId: string(call.id),
      name: string(call.name), output: call.result });
  }
  return processTypedText(parts, message.type);
}

const processTypedText = (parts: ChatMessagePart[], type: unknown): ChatMessagePart[] => type === 'thinking'
  ? parts.map(part => part.type === 'text' ? { type: 'thinking', thinking: part.text } : part) : parts;

/** Native providers join text blocks differently. Only reuse separators verified against the visible parts. */
export function chatMessageText(message: Record<string, unknown>, texts: string[], separator = ''): string {
  const { content, parts } = message;
  if (texts.length > 1 && Array.isArray(parts) && typeof content === 'string'
    && (content === texts.join('') || content === texts.join('\n'))) return content;
  return texts.join(separator);
}

function normalizeBlocks(blocks: unknown[]): ChatMessagePart[] {
  return blocks.flatMap((value): ChatMessagePart[] => {
    const block = record(value);
    switch (block.type) {
      case 'text': return typeof block.text === 'string' ? [{ type: 'text', text: block.text }] : [];
      case 'thinking': return typeof block.thinking === 'string' ? [{ type: 'thinking', thinking: block.thinking }] : [];
      case 'toolCall': case 'tool_use': return [{ type: 'toolCall', id: string(block.id),
        name: string(block.name) ?? '工具调用', arguments: block.arguments ?? block.input, status: string(block.status) ?? 'running' }];
      case 'toolResult': case 'tool_result': return [{ type: 'toolResult',
        toolCallId: string(block.toolCallId ?? block.tool_use_id ?? block.tool_call_id),
        name: string(block.name ?? block.toolName), output: block.output ?? block.content,
        status: string(block.status) ?? (block.isError === true || block.is_error === true ? 'failed' : 'completed'),
        isError: block.isError === true || block.is_error === true }];
      default: return [];
    }
  });
}

/** Preserve payloads without putting tool parameters/results into the answer. */
export const chatPartText = (value: unknown): string => typeof value === 'string' ? value
  : value === undefined ? '' : JSON.stringify(value, null, 2) ?? '';

export function chatProcessEventParts(event: Record<string, unknown>): ChatMessagePart[] {
  const nested = record(event.message ?? event.data);
  if (event.type === 'message') return normalizeChatMessageParts({ ...event, ...nested });
  if (event.type === 'thinking' || event.type === 'reasoning') {
    const text = event.text ?? event.delta ?? event.reasoning_content ?? event.reasoning;
    return typeof text === 'string' ? [{ type: 'thinking', thinking: text }] : [];
  }
  const id = string(event.tool_call_id ?? event.toolCallId ?? event.itemId ?? event.id);
  const name = string(event.tool_name ?? event.toolName ?? event.name);
  if (event.type === 'tool_execution_start' || event.type === 'tool_call'
    || event.type === 'tool_call_stream' && event.phase !== 'delta') return [{
    type: 'toolCall', id, name: name ?? '工具调用', arguments: event.arguments ?? event.input ?? event.args,
    status: string(event.status) ?? 'running',
  }];
  if (event.type === 'tool_call_stream' && event.phase === 'delta') return [{
    type: 'toolCall', id, name: name ?? '工具调用', arguments: event.delta, status: 'running',
  }];
  if (event.type === 'tool_execution_end' || event.type === 'tool_execution_update' || event.type === 'tool_result') return [
    ...(event.input !== undefined ? [{ type: 'toolCall' as const, id, name: name ?? '工具调用', arguments: event.input, status: string(event.status) }] : []),
    {
    type: 'toolResult', toolCallId: id, name, output: event.output ?? event.delta ?? event.content ?? event.result ?? string(event.error),
    status: string(event.status) ?? (event.type === 'tool_execution_update' ? 'running' : 'completed'),
    isError: event.isError === true || event.is_error === true || Boolean(event.error) || event.status === 'failed',
  }];
  return [];
}
