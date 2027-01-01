import { TOOLS } from './tools.js';
import { SYSTEM } from './prompt.js';

// The address used in the README for llama-server. Ollama (:11434/v1) and LM Studio (:1234/v1) speak the same API.
export const DEFAULT_BASE_URL = 'http://127.0.0.1:9931/v1';

const STOP_REASONS = { stop: 'end_turn', tool_calls: 'tool_use', length: 'max_tokens', content_filter: 'refusal' };

const functions = TOOLS.map(({ name, description, input_schema: parameters }) => ({
  type: 'function',
  function: { name, description, parameters },
}));

// The harness speaks the Anthropic message format; translate it to chat completions
export function toChatMessages(messages) {
  const chat = [{ role: 'system', content: SYSTEM }];
  for (const { role, content } of messages) {
    if (role === 'assistant') {
      const calls = content.filter((block) => block.type === 'tool_use');
      chat.push({
        role,
        content: content.filter((block) => block.type === 'text').map((block) => block.text).join('\n'),
        tool_calls: calls.map(({ id, name, input }) => ({
          id,
          type: 'function',
          function: { name, arguments: JSON.stringify(input ?? {}) },
        })),
      });
    } else if (content[0]?.type === 'tool_result') {
      for (const result of content) {
        chat.push({ role: 'tool', tool_call_id: result.tool_use_id, content: result.content });
      }
    } else {
      chat.push({ role, content: content.map((block) => block.text).join('\n\n') });
    }
  }
  return chat;
}

// Small models often send integers as strings
function parseArguments(text) {
  try {
    const input = JSON.parse(text);
    for (const key of ['block_index', 'after_block_index']) {
      if (typeof input?.[key] === 'string' && /^-?\d+$/.test(input[key])) input[key] = Number(input[key]);
    }
    return input;
  } catch {
    return null; // rejected by validation, and reported back to the model
  }
}

export function fromCompletion(data) {
  const choice = data.choices?.[0];
  if (!choice) throw Object.assign(new Error('Empty response'), { name: 'LocalModelError' });
  const text = (choice.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const calls = (choice.message?.tool_calls ?? []).map((call, i) => ({
    type: 'tool_use',
    id: call.id || `call_${Date.now()}_${i}`,
    name: call.function?.name,
    input: parseArguments(call.function?.arguments),
  }));
  let stopReason = STOP_REASONS[choice.finish_reason] ?? choice.finish_reason;
  // Some servers report "stop" even when they return tool calls
  if (calls.length > 0 && stopReason === 'end_turn') stopReason = 'tool_use';
  return {
    content: [...(text ? [{ type: 'text', text }] : []), ...calls],
    stop_reason: stopReason,
    usage: { input_tokens: data.usage?.prompt_tokens ?? 0, output_tokens: data.usage?.completion_tokens ?? 0 },
  };
}

export function createLocalModel({ baseUrl = DEFAULT_BASE_URL, model = 'local', fetchImpl = fetch } = {}) {
  return async ({ messages, maxTokens }, signal) => {
    const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: toChatMessages(messages),
        tools: functions,
        max_tokens: maxTokens,
        temperature: 0.2,
        // Thinking is slow on a laptop; servers that do not know this field ignore it
        chat_template_kwargs: { enable_thinking: false },
      }),
      // A redirect could carry the document to another host
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      throw Object.assign(new Error('Local model request failed'), { name: 'LocalModelError', status: response.status });
    }
    return fromCompletion(await response.json());
  };
}
