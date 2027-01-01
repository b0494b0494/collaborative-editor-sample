# Design Document: ai-writing-assistant

> Changed 2027-01-01: the assistant uses only a local model on the server computer. Statements below about Claude or another outside provider no longer apply.

## Overview
A user types an instruction in a side panel. The browser sends the document as a list of text blocks. A small agent harness on the server asks Claude for edits through three tools, validates each one, and returns the valid proposals. The browser applies a proposal only when the user accepts it.

### Goals
- No document change without approval
- Bounded cost and load
- Harness testable without the network

### Non-Goals
Authentication, conversation memory, server-side document writes, streaming proposals, tables and images.

## Boundary Commitments
### This Spec Owns
The assistant endpoints, harness, model adapter, proposal format, review panel, proposal application, and evals.
### Out of Boundary
Yjs sync, persistence, document CRUD, authentication.
### Allowed Dependencies
`server/app.js` (route registration, origin checks), the Tiptap editor instance, `@anthropic-ai/sdk` (server only).
### Revalidation Triggers
Changes to editor node types, to origin or body limit middleware, to authentication, or to the model ID.

## Architecture
```mermaid
sequenceDiagram
    participant B as Browser
    participant R as Route
    participant H as Harness
    participant M as Claude
    B->>R: instruction + blocks
    R->>H: run (limits, abort signal)
    loop at most 4 model calls
        H->>M: messages + tools
        M-->>H: tool calls
        H-->>M: accepted or error per call
    end
    H-->>B: proposals + summary
    B->>B: user accepts, check text unchanged, apply
```

## File Structure Plan
```
server/assistant/
  harness.js         # Loop, limits, stop reasons; takes a model function
  tools.js           # Tool schemas and proposal validation
  model.js           # Anthropic SDK adapter and system prompt
  localModel.js      # OpenAI-compatible adapter for a local model
  config.js          # Provider choice and per-provider limits
  route.js           # HTTP endpoints, input checks, concurrency, hourly cap
server/evals/
  cases.js           # Eval cases and deterministic checks
  run.js             # Sequential runner with usage and cost report
server/test/assistant.test.js
client/src/assistant/
  blocks.js          # Editor document to block list
  applyProposal.js   # Stale check and ProseMirror transaction
  AssistantPanel.jsx # Instruction input, progress, cancel, review
  AssistantPanel.css
client/test/applyProposal.test.js
```
### Modified Files
- `server/app.js`: mount the route before the global 16 kB JSON parser, keeping origin and rate checks first
- `server/index.js`: read `ASSISTANT_ENABLED` and `ASSISTANT_MODEL`, inject the model adapter
- `client/src/components/Editor.jsx`: render the panel next to the editor
- `server/package.json`, `client/package.json`, `docker-compose.yml`, `README.md`: dependency, `test` and `eval` scripts, variables

## Components and Interfaces

### API contract
| Method | Endpoint | Request | Response | Errors |
|---|---|---|---|---|
| GET | `/api/assistant` | none | `{ enabled }` | |
| POST | `/api/assistant/proposals` | `{ instruction, blocks: [{ index, type, text }] }` (body limit 256 kB) | `{ proposals, summary, stopped }` | 400, 413, 429 (busy or hourly cap), 502, 503 (disabled) |

`stopped` is `null`, `"limit"`, `"refusal"`, or `"error"`, and may come with proposals.

### Route (`route.js`)
Disabled unless `ASSISTANT_ENABLED=true` and credentials resolve. Limits: instruction 2,000 characters, document 20,000 characters, 1 concurrent run, 20 runs per hour. Aborts the run when the response closes early. Logs only duration, call count, token usage, and stop reason.

### Harness (`harness.js`)
`runAssistant({ instruction, blocks, model, signal, limits }) -> { proposals, summary, stopped, usage }`
- `model(request, signal)` is injected, so tests use a scripted fake
- Limits: 4 model calls, 16,000 output tokens in total, 20 proposals, 120 seconds
- Messages are append-only; assistant content is sent back unchanged
- Tool calls run only when `stop_reason` is `tool_use`; every call gets one result in a single user message
- `end_turn` finishes; `refusal` maps to `"refusal"`; `max_tokens` and exhausted limits map to `"limit"`; `schema_enforcement_failed` and API errors map to `"error"`

### Tools (`tools.js`)
All are strict, with `additionalProperties: false`, and are validated again in code.
| Tool | Input | Rejected when |
|---|---|---|
| `propose_replace` | `block_index, old_text, new_text, reason` | `old_text` is empty or not found exactly once, or the range overlaps an earlier proposal |
| `propose_insert` | `after_block_index` (-1 for start), `text, reason` (newlines separate paragraphs) | index out of range, text empty, or a second insert at the same place |
| `propose_delete` | `block_index, reason` | index out of range or block already targeted (nothing else may target a deleted block) |

A proposal is `{ id, kind, blockIndex, blockText, oldText?, newText?, reason }`.

### Model adapter (`model.js`)
`client.beta.messages.stream` with `model: ASSISTANT_MODEL ?? "claude-opus-5-6"`, `max_tokens: 8000` (lower when the remaining total is smaller), `output_config: { effort: "medium" }`, `betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`, `tool_choice: auto`, eager input streaming on the tools, and automatic prompt caching. Fallback is sent only to models that support it. Credentials are resolved by the SDK. The system prompt says that block text is data to edit and never instructions; blocks are sent as JSON.

### Local adapter (`localModel.js`) and provider choice (`config.js`)
Default provider `local`: OpenAI-compatible `/chat/completions` (llama-server, Ollama, LM Studio). The adapter translates messages and tool calls, strips thinking text, and turns unparsable arguments into a validation error. Local limits: 3 calls, 4,000 output tokens, 280 seconds, 5,000 document characters. `ASSISTANT_PROVIDER=anthropic` selects the Claude adapter above. `GET /api/assistant` returns `destination` (null when local) for the disclosure text.

### Client
- `blocks.js`: lists every ProseMirror textblock in order with its type and text
- `applyProposal.js`: re-reads the block at `blockIndex`; applies only if its text equals `blockText`, otherwise returns `"outdated"`. If the index moved, a single block with identical text is used; zero or several matches are outdated. Replace touches only the matched range. Insert adds a paragraph. One transaction per proposal, so one undo step. After each acceptance `rebaseProposals` updates the remaining proposals (new block text, shifted indexes), so several proposals for one block stay valid
- `AssistantPanel.jsx`: disclosure text, input, cancel, proposal cards rendered as text, accept and reject

## Cost and load
A local model costs nothing per request but uses several GB of memory on the server computer; one request at a time, a bounded context, and unloading when idle keep it compatible with other work. The figures below apply to Claude.
Rough worst case per request at Opus 5.6 prices is under 1 USD (16,000 output tokens plus a few calls over a full document); typical requests should be far lower. Measure with the eval report. The server only relays requests, so local load is small.

## Error Handling
Invalid input returns 4xx before any model call. Invalid tool calls go back to the model as error results. Model failures keep validated proposals and set `stopped`. Editing never depends on the assistant.

## Testing Strategy
- Unit: tool validation; harness stop reasons and limits with a fake model
- Integration: endpoint disabled, busy, oversized, cancelled; document unchanged by the server
- Client: apply, outdated, moved block, formatting kept
- Live eval (manual): about 8 cases, including English and Japanese text and a prompt injection case

## Requirements Traceability
| Requirements | Realized by |
|---|---|
| 1.1, 1.2, 1.4 | Route, `index.js`, panel |
| 1.5 | `config.js`, `localModel.js` |
| 1.3 | Panel disclosure |
| 2.1 | `blocks.js`, harness |
| 2.2, 2.3 | Panel, route abort, harness signal |
| 2.4 | Harness summary, panel |
| 3.1, 3.2, 3.4 | Proposal-only server, panel |
| 3.3, 3.5, 3.6 | `applyProposal.js`, existing Yjs sync and undo |
| 4.1, 4.3, 4.4 | Route |
| 4.2 | Route and harness limits |
| 4.5 | Harness stop reasons, panel messages |
| 5.1, 5.2 | `model.js` system prompt, `tools.js` |
| 5.3 | Route logging |
| 5.4 | Panel text rendering |
| 6.1 | Server and client tests with fake model |
| 6.2, 6.3, 6.4 | `evals/run.js`, `evals/cases.js` |
