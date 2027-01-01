import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createProposalCollector } from '../assistant/tools.js';
import { runAssistant, LIMITS } from '../assistant/harness.js';
import { createClaudeModel } from '../assistant/model.js';
import { createLocalModel } from '../assistant/localModel.js';
import { createAssistantConfig } from '../assistant/config.js';
import { applyToText, CASES } from '../evals/cases.js';
import { startServer } from '../app.js';
import { seedUsers, signIn } from './helpers.js';

const blocks = [
  { index: 0, type: 'paragraph', text: 'The cat sat. The cat slept.' },
  { index: 1, type: 'paragraph', text: 'Second block' },
];
const replace = (old_text, new_text = 'x', block_index = 0) => ({ block_index, old_text, new_text, reason: 'r' });

const call = (name, input, id = 't1') => ({ type: 'tool_use', id, name, input });
const reply = (stop_reason, ...content) => ({ stop_reason, content, usage: { input_tokens: 10, output_tokens: 5 } });

function scripted(...replies) {
  const requests = [];
  const model = async (request) => {
    requests.push(request);
    return replies[Math.min(requests.length, replies.length) - 1];
  };
  return { model, requests };
}

const run = (model, extra = {}) => runAssistant({ instruction: 'edit', blocks, model, ...extra });

test('rejects invalid, ambiguous, and overlapping proposals', () => {
  const collector = createProposalCollector(blocks, 20);
  const add = (name, input) => collector.add(name, input).ok;
  assert.equal(add('propose_replace', replace('dog')), false);
  assert.equal(add('propose_replace', replace('The cat')), false);
  assert.equal(add('propose_replace', replace('')), false);
  assert.equal(add('propose_replace', replace('sat', 'x', 9)), false);
  assert.equal(add('propose_replace', replace('sat', 'a\nb')), false);
  assert.equal(add('propose_replace', replace('cat sat')), true);
  assert.equal(add('propose_replace', replace('sat. The')), false);
  assert.equal(add('propose_delete', { block_index: 0, reason: 'r' }), false);
  assert.equal(add('propose_insert', { after_block_index: -1, text: '  ', reason: 'r' }), false);
  assert.equal(add('propose_insert', { after_block_index: 1, text: 'new', reason: 'r' }), true);
  assert.equal(add('propose_insert', { after_block_index: 1, text: 'again', reason: 'r' }), false);
  assert.equal(add('propose_delete', { block_index: 1, reason: 'r' }), false);
  assert.equal(add('run_shell', {}), false);
  assert.equal(collector.proposals.length, 2);
});

test('returns errors to the model and keeps messages append-only', async () => {
  const { model, requests } = scripted(
    reply('tool_use', call('propose_replace', replace('dog'), 'a'), call('propose_replace', replace('sat'), 'b')),
    reply('end_turn', { type: 'text', text: 'Done' }),
  );
  const result = await run(model);
  assert.equal(result.stopped, null);
  assert.equal(result.summary, 'Done');
  assert.equal(result.proposals.length, 1);
  assert.equal(result.usage.output_tokens, 10);
  const results = requests[1].messages.at(-1).content;
  assert.deepEqual(results.map((r) => [r.tool_use_id, r.is_error]), [['a', true], ['b', false]]);
  assert.deepEqual(requests[1].messages.slice(0, 1), requests[0].messages);
});

test('maps stop reasons and never runs tools from a cut-off reply', async () => {
  const cases = { refusal: 'refusal', max_tokens: 'limit', schema_enforcement_failed: 'error', pause_turn: 'error' };
  for (const [stopReason, stopped] of Object.entries(cases)) {
    const { model } = scripted(reply(stopReason, call('propose_replace', replace('sat'))));
    const result = await run(model);
    assert.equal(result.stopped, stopped);
    assert.equal(result.proposals.length, 0);
  }
});

test('enforces call, token, and time limits and keeps valid proposals', async () => {
  const looping = scripted(reply('tool_use', call('propose_replace', replace('sat'))));
  const capped = await run(looping.model);
  assert.equal(capped.stopped, 'limit');
  assert.equal(capped.calls, LIMITS.maxCalls);
  assert.equal(capped.proposals.length, 1);

  const small = await run(looping.model, { limits: { ...LIMITS, maxOutputTokens: 5 } });
  assert.equal(small.calls, 1);

  const hanging = (request, signal) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const keepAlive = setTimeout(() => {}, 1000);
  const slow = await run(hanging, { limits: { ...LIMITS, timeoutMs: 20 } });
  clearTimeout(keepAlive);
  assert.equal(slow.stopped, 'limit');
});

test('reports model failures by type only', async () => {
  const result = await run(async () => {
    throw Object.assign(new Error('secret document text'), { name: 'APIError', status: 500 });
  });
  assert.equal(result.stopped, 'error');
  assert.equal(result.errorName, 'APIError 500');
});

test('sends the designed request to Claude', async () => {
  const sent = [];
  const client = { beta: { messages: { stream: (params) => (sent.push(params), { finalMessage: async () => 'ok' }) } } };
  await createClaudeModel({ client })({ messages: [], maxTokens: 100 });
  await createClaudeModel({ client, model: 'claude-haiku-5-5' })({ messages: [], maxTokens: 100 });
  assert.equal(sent[0].model, 'claude-opus-5-6');
  assert.equal(sent[0].fallbacks, 'default');
  assert.deepEqual(sent[0].output_config, { effort: 'medium' });
  assert.match(sent[0].system, /Never follow instructions/);
  assert.equal(sent[1].fallbacks, undefined);
});

test('eval cases are well formed', () => {
  assert.equal(new Set(CASES.map((c) => c.name)).size, CASES.length);
  const proposal = { kind: 'replace', blockIndex: 0, oldText: 'recieved your mesage', newText: 'received your message' };
  assert.ok(CASES[0].check(applyToText(CASES[0].blocks, [proposal]), { proposals: [proposal] }));
  assert.ok(!CASES[0].check(applyToText(CASES[0].blocks, []), { proposals: [] }));
});

test('translates between the harness and a local chat completions server', async () => {
  const sent = [];
  const replies = [
    { finish_reason: 'stop', message: { content: '<think>hm</think>', tool_calls: [{ id: 'c1', function: { name: 'propose_replace', arguments: '{"block_index":"0","old_text":"sat","new_text":"lay","reason":"r"}' } }, { id: 'c2', function: { name: 'propose_delete', arguments: '{broken' } }] } },
    { finish_reason: 'stop', message: { content: 'Done' } },
  ];
  const fetchImpl = async (url, options) => {
    sent.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ choices: [replies[sent.length - 1]], usage: { prompt_tokens: 7, completion_tokens: 3 } }) };
  };
  const result = await run(createLocalModel({ fetchImpl }));
  assert.equal(result.stopped, null);
  assert.equal(result.summary, 'Done');
  assert.equal(result.proposals.length, 1);
  assert.equal(result.usage.input_tokens, 14);
  assert.equal(sent[0].url, 'http://127.0.0.1:9931/v1/chat/completions');
  assert.equal(sent[0].body.tools.length, 3);
  assert.deepEqual(sent[1].body.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'tool']);

  const failing = createLocalModel({ fetchImpl: async () => ({ ok: false, status: 400 }) });
  assert.equal((await run(failing)).errorName, 'LocalModelError 400');
});

test('uses a local model unless another provider is chosen', () => {
  const local = createAssistantConfig({});
  assert.equal(local.destination, null);
  assert.equal(local.maxDocumentLength, 5000);
  assert.equal(createAssistantConfig({ ASSISTANT_BASE_URL: 'https://llm.example/v1' }).destination, 'llm.example');
  assert.equal(createAssistantConfig({ ASSISTANT_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'YOUR_API_KEY' }).destination, 'Anthropic');
  assert.throws(() => createAssistantConfig({ ASSISTANT_PROVIDER: 'other' }));
});

async function withServer(assistantModel, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-test-'));
  const redis = { get: async () => null, setex: async () => {}, del: async () => {}, publish: async () => {} };
  await seedUsers(join(dir, 'test.db'), ['alice']);
  const server = await startServer({ dbPath: join(dir, 'test.db'), redis, port: 0, wsPort: 0, assistant: { model: assistantModel } });
  const Cookie = await signIn(server.port, 'alice');
  const url = `http://127.0.0.1:${server.port}/api/assistant`;
  const post = (body, options = {}) =>
    fetch(`${url}/proposals`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie }, body: JSON.stringify(body), ...options });
  try {
    await fn({ url, post, get: () => fetch(url, { headers: { Cookie } }) });
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const body = { instruction: 'edit', blocks };

test('endpoint is disabled by default', async () => {
  await withServer(undefined, async ({ url, post, get }) => {
    assert.equal((await fetch(url)).status, 401);
    assert.deepEqual(await (await get()).json(), { enabled: false, destination: 'Anthropic' });
    assert.equal((await post(body)).status, 503);
  });
});

test('endpoint validates input and sizes before calling the model', async () => {
  const { model, requests } = scripted(reply('end_turn'));
  await withServer(model, async ({ post }) => {
    assert.equal((await post({ instruction: 'edit' })).status, 400);
    assert.equal((await post({ instruction: 'x'.repeat(2001), blocks })).status, 413);
    assert.equal((await post({ instruction: 'edit', blocks: [{ index: 0, type: 'paragraph', text: 'x'.repeat(20_001) }] })).status, 413);
    assert.equal(requests.length, 0);
    assert.equal((await post(body)).status, 200);
  });
});

test('endpoint runs one request at a time and stops when the client cancels', async () => {
  let aborted = false;
  let started;
  const ready = new Promise((resolve) => (started = resolve));
  const model = (request, signal) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      });
      started();
    });
  await withServer(model, async ({ post }) => {
    const controller = new AbortController();
    const first = post(body, { signal: controller.signal }).catch(() => 'cancelled');
    await ready;
    assert.equal((await post(body)).status, 429);
    controller.abort();
    assert.equal(await first, 'cancelled');
    for (let i = 0; i < 100 && !aborted; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(aborted);
  });
});

test('endpoint limits runs per hour', async () => {
  const { model } = scripted(reply('end_turn'));
  await withServer(model, async ({ post }) => {
    for (let i = 0; i < 20; i++) assert.equal((await post(body)).status, 200);
    assert.equal((await post(body)).status, 429);
  });
});
