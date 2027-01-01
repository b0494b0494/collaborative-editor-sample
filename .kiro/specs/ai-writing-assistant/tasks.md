# Implementation Plan

- [x] 1. Server core: proposals and harness
- [x] 1.1 Define the three edit tools and proposal validation
  - Invalid, ambiguous, and overlapping edits are rejected with a reason
  - Done when unit tests pass for every rejection rule
  - _Requirements: 5.2_
- [x] 1.2 Build the agent loop with an injected model
  - Enforce call, token, proposal, and time limits; handle every stop reason; honor cancellation
  - Done when scripted-model tests cover each stop reason and limit with no network
  - _Requirements: 2.1, 2.4, 4.2, 4.5, 6.1_

- [x] 2. Server boundary
- [x] 2.1 Connect the loop to Claude
  - System prompt keeps document text as data; refusal fallback and effort are set
  - Done when a request captured by a stub client matches the design
  - _Requirements: 5.1_
- [x] 2.2 Expose the assistant endpoints with opt-in and limits
  - Disabled by default; concurrency, hourly cap, size checks, abort on disconnect, content-free logs
  - Done when integration tests show 503, 429, 413, and cancellation, and the stored document is unchanged
  - _Depends: 1.2, 2.1_
  - _Requirements: 1.1, 1.2, 1.4, 2.3, 3.1, 4.1, 4.3, 4.4, 5.3_

- [x] 3. Client review and apply
- [x] 3.1 (P) Turn the editor into blocks and apply accepted proposals
  - Done when tests show replace, insert, delete, outdated, moved block, kept formatting, and single-step undo
  - _Boundary: blocks, applyProposal_
  - _Requirements: 3.3, 3.5, 3.6_
- [x] 3.2 Build the assistant panel
  - Disclosure, input, progress, cancel, proposal cards as plain text, accept and reject, error messages
  - Done when the panel works in the browser against a scripted model and is hidden when disabled
  - _Depends: 2.2, 3.1_
  - _Requirements: 1.2, 1.3, 2.2, 2.4, 3.2, 3.4, 4.5, 5.4_

- [x] 3.3 Use a local model by default
  - Done when scripted tests cover the translation and provider choice
  - _Requirements: 1.3, 1.5_

- [x] 4. Validation
- [x] 4.1 Add the manual live eval
  - About 8 cases in English and Japanese, including prompt injection; sequential; usage and cost report
  - Done when `npm run eval` prints per-case results and cost, and `npm test` never calls the API
  - Live run with the local Qwen3.5-2B model: 7 of 8 passed (fails nothing-to-change). A local run reports tokens and no cost. No live Claude run has been made
  - _Requirements: 6.1, 6.2, 6.3, 6.4_
- [x] 4.2 Verify two-user behavior end to end and document setup
  - Done when a second client sees an accepted change, a concurrent edit marks the proposal outdated, and the README lists the variables
  - _Depends: 3.2_
  - _Requirements: 3.3, 3.5_
