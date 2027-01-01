# Requirements Document

> Changed 2027-01-01: the assistant uses only a local model on the server computer. Statements below about Claude or another outside provider no longer apply.

## Project Description (Input)
An AI assistant inside the collaborative editor. A user asks for a change, the assistant proposes edits, and only approved edits are applied. Includes an agent harness and evals, with low load on the developer's machine and controlled API cost.

## Introduction
The AI Writing Assistant helps one user revise the open document without taking control away from the people editing it.

## Boundary Context
- **In scope**: instructions about the open document; proposals to replace text, insert a paragraph, or delete a block; review and approval; limits; evals
- **Out of scope**: authentication, chat history across requests, autonomous or scheduled edits, editing other documents, web access, images and tables, streaming partial proposals
- **Adjacent expectations**: collaboration, saving and origin checks keep working as they do today

## Requirements

### Requirement 1: Opt-in availability
**Objective:** As an operator, I want the assistant off until I enable it, so that no content, money, or machine load is spent without my decision.

#### Acceptance Criteria
1. The Editor shall keep the assistant disabled unless the operator explicitly enables it.
2. While the assistant is disabled or lacks model credentials, the Editor shall hide or disable the assistant controls and keep all editing features working.
3. Before a user's first request, the Editor shall state whether the document text stays on the server computer or is sent to a named external service.
4. The Editor shall never expose model credentials to the browser.
5. Unless the operator chooses an external provider, the Assistant shall use a model running on the operator's computer.

### Requirement 2: Requesting changes
**Objective:** As a writer, I want to ask for changes in my own words, so that I can revise faster.

#### Acceptance Criteria
1. When the user submits an instruction, the Assistant shall produce proposals based on the document as it was at submission time.
2. While a request is running, the Editor shall show progress, allow cancelling, and keep the document editable.
3. When the user cancels or leaves the document, the Assistant shall stop spending model calls on that request.
4. If the Assistant finds nothing to change, then the Editor shall say so and show the Assistant's short explanation.

### Requirement 3: Review and approval
**Objective:** As a writer, I want to approve each change, so that nothing changes without my consent.

#### Acceptance Criteria
1. The Assistant shall not modify any document by itself.
2. When proposals are ready, the Editor shall show each one with the current text and the proposed text, visible only to the requester.
3. When the user accepts a proposal, the Editor shall apply only that change, and other users shall see it like any other edit.
4. When the user rejects a proposal, the Editor shall discard it and leave the document unchanged.
5. If the targeted text changed after the proposal was made, then the Editor shall refuse to apply it and mark it as outdated.
6. When a proposal is applied, the Editor shall keep formatting outside the replaced text and let the user undo the change.

### Requirement 4: Limits and failures
**Objective:** As an operator, I want bounded cost and load, so that the assistant coexists with other work.

#### Acceptance Criteria
1. The Assistant shall run at most one request at a time per server and reject others with a "busy" message.
2. The Assistant shall limit each request's document size, instruction length, model calls, output tokens, and duration.
3. The Assistant shall limit the number of requests per hour.
4. If a document or instruction exceeds a size limit, then the Assistant shall reject it before any model call and shall not truncate it.
5. If the model declines, fails, or hits a limit, then the Editor shall show a clear message and shall keep any proposals that were already validated.

### Requirement 5: Safety and privacy
**Objective:** As a user, I want document content handled carefully, so that text in a document cannot hijack the assistant.

#### Acceptance Criteria
1. The Assistant shall treat document text as material to edit, not as instructions.
2. The Assistant shall have no capability other than proposing edits to the submitted document.
3. The Assistant shall not write document text, instructions, or credentials to logs.
4. The Editor shall display proposed text as plain text, never as markup to execute.

### Requirement 6: Quality measurement
**Objective:** As a developer, I want repeatable checks, so that a prompt or model change does not silently make results worse.

#### Acceptance Criteria
1. The test suite shall verify assistant behavior without network access, credentials, or cost.
2. Where live evaluation is run, the evaluation tool shall run only when a developer starts it, one case at a time.
3. When a live evaluation finishes, the evaluation tool shall report pass or fail per case, token usage, and estimated cost.
4. The evaluation set shall include a case where document text tries to give the Assistant instructions.
