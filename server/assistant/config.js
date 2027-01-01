import { LIMITS } from './harness.js';
import { createLocalModel, DEFAULT_BASE_URL } from './localModel.js';

// This computer, including as seen from a container running on it
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', 'host.docker.internal'];

// A laptop-sized model has a small context window and generates slowly
const LOCAL_LIMITS = { ...LIMITS, maxCalls: 3, maxOutputTokens: 4000, maxTokensPerCall: 2000, timeoutMs: 280_000 };
const LOCAL_DOCUMENT_LENGTH = 5000;

// Document text must not leave the computer, so only a model server on it is accepted
export function createAssistantConfig(env = process.env) {
  const baseUrl = env.ASSISTANT_BASE_URL || DEFAULT_BASE_URL;
  const { hostname } = new URL(baseUrl);
  if (!LOCAL_HOSTS.includes(hostname)) {
    throw new Error(`ASSISTANT_BASE_URL must point to this computer, not ${hostname}`);
  }
  const name = env.ASSISTANT_MODEL || 'local';
  return {
    name,
    model: createLocalModel({ baseUrl, model: name }),
    limits: LOCAL_LIMITS,
    maxDocumentLength: Number(env.ASSISTANT_MAX_DOCUMENT_CHARS) || LOCAL_DOCUMENT_LENGTH,
  };
}
