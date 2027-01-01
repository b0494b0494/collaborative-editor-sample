import express from 'express';
import { runAssistant, LIMITS } from './harness.js';

export const MAX_INSTRUCTION_LENGTH = 2000;
export const MAX_DOCUMENT_LENGTH = 20_000;
const MAX_BLOCKS = 1000;
const MAX_RUNS_PER_HOUR = 20;

// `model` is null while the assistant is disabled. `destination` names the outside
// service that receives document text, or is null when the model is local.
export function createAssistantRouter({
  model,
  limits = LIMITS,
  maxDocumentLength = MAX_DOCUMENT_LENGTH,
  destination = 'Anthropic',
}) {
  const router = express.Router();
  let running = false;
  let startedAt = [];

  router.get('/', (req, res) => res.json({ enabled: Boolean(model), destination }));

  router.post('/proposals', express.json({ limit: '256kb' }), async (req, res, next) => {
    if (!model) return res.status(503).json({ error: 'The assistant is disabled' });

    const { instruction, blocks } = req.body ?? {};
    const validBlock = (block, i) =>
      block?.index === i && typeof block.type === 'string' && block.type.length <= 40 && typeof block.text === 'string';
    if (typeof instruction !== 'string' || !instruction.trim() || !Array.isArray(blocks) || !blocks.every(validBlock)) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    const length = blocks.reduce((total, block) => total + block.text.length, 0);
    if (instruction.length > MAX_INSTRUCTION_LENGTH) return res.status(413).json({ error: 'The instruction is too long' });
    if (length > maxDocumentLength || blocks.length > MAX_BLOCKS) {
      return res.status(413).json({ error: 'The document is too large for the assistant' });
    }

    if (running) return res.status(429).json({ error: 'The assistant is busy. Try again in a moment.' });
    const now = Date.now();
    startedAt = startedAt.filter((time) => now - time < 3_600_000);
    if (startedAt.length >= MAX_RUNS_PER_HOUR) return res.status(429).json({ error: 'Hourly limit reached' });

    running = true;
    startedAt.push(now);
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    try {
      const clean = blocks.map(({ index, type, text }) => ({ index, type, text }));
      const result = await runAssistant({ instruction, blocks: clean, model, limits, signal: controller.signal });
      const { proposals, summary, stopped, usage, calls, errorName } = result;
      // Never log the instruction or document text
      console.log('Assistant run', JSON.stringify({ ms: Date.now() - now, calls, stopped, errorName, usage }));
      if (controller.signal.aborted) return;
      if (stopped === 'error' && proposals.length === 0) {
        return res.status(502).json({ error: 'The assistant could not complete the request' });
      }
      res.json({ proposals, summary, stopped });
    } catch (err) {
      next(err);
    } finally {
      running = false;
    }
  });

  return router;
}
