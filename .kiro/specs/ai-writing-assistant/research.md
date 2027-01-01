# Research and Design Decisions

## Discovery (integration-focused)
- The shared document is a Yjs fragment owned by Tiptap/ProseMirror. Editing it on the server would duplicate the editor schema.
- The server limits JSON bodies to 16 kB, so the assistant route needs its own limit.
- There is no authentication, so anyone who can reach the server could spend API budget. Hence opt-in, concurrency 1, hourly cap.
- Claude API facts (from the Claude Code `claude-api` reference, cached 2026-12-10; re-check before implementing): `claude-opus-5-6` is $4 / $20 per MTok, thinking cannot be disabled, default effort is `medium`, forced `tool_choice` returns 400, `refusal` and `schema_enforcement_failed` stop reasons exist, server-side refusal fallback uses beta `server-side-fallback-2026-07-01`. It requires 30-day data retention.

## Decisions
| Decision | Chosen | Rejected and why |
|---|---|---|
| Who applies edits | Browser, on approval | Server-side Yjs writes: risk to shared data, schema duplication |
| How the model sees the document | Block list sent by the browser | Server reads Yjs: may differ from what the user sees |
| Loop | Small manual loop on the Messages API | Agent SDK: heavier, brings file and shell tools. Tool runner: beta, less control over limits |
| Edit shape | Exact substring replacement, block insert, block delete | Whole-document rewrite: loses formatting, conflicts with others |
| Eval runner | Plain Node script with deterministic checks | Eval frameworks: extra dependencies, not needed for about 8 cases |

## Change: local model by default (2027-01-01)
The user asked for a local LLM. The target machine is an Apple M2 with 8 GB of memory and `llama-server` installed. Candidate: `unsloth/Qwen3.5-4B-GGUF` `Q4_K_M` (2.74 GB, Apache-2.0, supports tool calling). Its quality on this task is not yet evaluated.

### Measured on the target machine (single runs)
| Model | Memory taken at load | Eval | Seconds per case |
|---|---|---|---|
| Qwen3.5-4B Q4_K_M | about 50% of 8 GB | 7/8 | 6 to 32 |
| Qwen3.5-2B Q4_K_M | about 24% of 8 GB | 7/8 | 2 to 6 |

The 2B model is the documented default. Both failed at least once on a case that should produce no change or a replacement.

## Open questions for the reviewer
1. Model: `claude-opus-5-6` by default. Cheaper models (`claude-sonnet-5-6`, `claude-haiku-5-5`) are a cost choice to confirm with evals.
2. Limits: are 20,000 characters, 4 model calls, and 20 requests per hour right?
