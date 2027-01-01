# Requirements Document

## Introduction
Anyone who can reach the server can currently read, change and delete every document. This feature gives each person their own account and limits each document to its owner and the people the owner shares it with.

## Boundary Context
- **In scope**: accounts, sign-in and sign-out, per-document access for the HTTP API, the real-time connection and the AI assistant, sharing, existing documents
- **Out of scope**: self-registration, password reset by email, external sign-in providers, read-only sharing, roles other than owner and collaborator, HTTPS termination
- **Adjacent expectations**: the app stays a localhost application unless the operator puts HTTPS in front of it

## Requirements

### Requirement 1: Accounts
**Objective:** As the operator, I want to create accounts myself, so that strangers cannot register

#### Acceptance Criteria
1. The system shall let the operator create, disable and reset the password of an account with a command run on the server
2. The system shall not offer a way to create an account over the network
3. The system shall store passwords only as salted hashes made by a deliberately slow function
4. If a password is shorter than 12 characters, then the system shall reject it
5. The system shall never write passwords or session tokens to logs

### Requirement 2: Sign-in and sessions
**Objective:** As a user, I want to sign in once and stay signed in, so that I can work without repeating it

#### Acceptance Criteria
1. When a user submits a correct name and password, the system shall start a session that page scripts cannot read
2. If the name or password is wrong or the account is disabled, then the system shall answer with one message that does not say which
3. If sign-in fails repeatedly for a name or an address, then the system shall delay further attempts
4. When a user signs out, or the operator disables the account or resets its password, the system shall end the affected sessions and close their real-time connections
5. When a session is older than 7 days, the system shall require a new sign-in

### Requirement 3: Document access
**Objective:** As a user, I want my documents to be private, so that others see only what I share

#### Acceptance Criteria
1. While a visitor is not signed in, the system shall refuse every document, sharing and assistant request and every real-time connection
2. When a user creates a document, the system shall record that user as its owner
3. The system shall list only the documents a user owns or has been given
4. If a user asks for a document they cannot access, then the system shall answer as if it does not exist
5. The system shall let only the owner delete a document

### Requirement 4: Sharing
**Objective:** As an owner, I want to share a document with named users, so that we can edit it together

#### Acceptance Criteria
1. When an owner adds an existing user by name, the system shall let that user read and edit the document
2. When an owner removes a user, the system shall close that user's real-time connection to the document and refuse further access
3. The system shall let only the owner add or remove users
4. The system shall show collaborators' account names on their cursors

### Requirement 5: Existing documents
**Objective:** As the operator, I want to keep the documents that already exist, so that nothing is lost

#### Acceptance Criteria
1. While a document has no owner, the system shall not show it to anyone
2. The system shall let the operator give ownerless documents to an account with a command run on the server
3. The system shall not delete or rewrite document content when it upgrades the database
