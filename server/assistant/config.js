import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { LIMITS } from './harness.js';
import { createClaudeModel, DEFAULT_MODEL } from './model.js';
import { createLocalModel, DEFAULT_BASE_URL } from './localModel.js';

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', 'host.docker.internal'];

// A laptop-sized model has a small context window and generates slowly
const LOCAL_LIMITS = { ...LIMITS, maxCalls: 3, maxOutputTokens: 4000, maxTokensPerCall: 2000, timeoutMs: 280_000 };
const LOCAL_DOCUMENT_LENGTH = 5000;

// The provider decides where document text goes, so it is explicit and local by default
export function createAssistantConfig(env = process.env) {
  const provider = env.ASSISTANT_PROVIDER || 'local';
  const maxDocumentLength = Number(env.ASSISTANT_MAX_DOCUMENT_CHARS) || undefined;

  if (provider === 'local') {
    const baseUrl = env.ASSISTANT_BASE_URL || DEFAULT_BASE_URL;
    const { hostname } = new URL(baseUrl);
    const name = env.ASSISTANT_MODEL || 'local';
    return {
      name,
      model: createLocalModel({ baseUrl, model: name }),
      limits: LOCAL_LIMITS,
      maxDocumentLength: maxDocumentLength ?? LOCAL_DOCUMENT_LENGTH,
      destination: LOCAL_HOSTS.includes(hostname) ? null : hostname,
    };
  }

  if (provider === 'anthropic') {
    const hasCredentials =
      env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || existsSync(join(homedir(), '.config', 'anthropic'));
    if (!hasCredentials) return null;
    const name = env.ASSISTANT_MODEL || DEFAULT_MODEL;
    return {
      name,
      model: createClaudeModel({ model: name }),
      limits: LIMITS,
      maxDocumentLength,
      destination: 'Anthropic',
    };
  }

  throw new Error(`Unknown ASSISTANT_PROVIDER: ${provider}`);
}
