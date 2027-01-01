# Requirements Document

## Introduction
The app can only be used safely on the computer that runs it, because it has no HTTPS. This feature lets devices on the same home or office network use it over HTTPS.

## Boundary Context
- **In scope**: an HTTPS entry point for one LAN host, a certificate made on the server computer, configuration and setup documentation
- **Out of scope**: access from the internet, public certificates and domain names, VPN setup, self-registration, changes to sharing; multi-factor and external sign-in are later phases (see `.kiro/steering/roadmap.md`)
- **Adjacent expectations**: Caddy is installed by the operator. The operator trusts the certificate on each device. Local development keeps working without either

## Requirements

### Requirement 1: One HTTPS entry point
**Objective:** As a user, I want to open one HTTPS address from my device, so that my password and documents are encrypted on the network

#### Acceptance Criteria
1. When a device opens the configured HTTPS address, the system shall serve the editor, the API and the real-time connection from that one address
2. While LAN mode is running, the system shall accept connections from other devices only through the HTTPS entry point
3. When a device opens the address over HTTP, the system shall redirect it to HTTPS without accepting credentials
4. The system shall serve the built client, not the development server

### Requirement 2: Safe settings behind the entry point
**Objective:** As the operator, I want the protections to keep working behind a proxy, so that LAN access does not weaken them

#### Acceptance Criteria
1. While LAN mode is running, the system shall send the session cookie over HTTPS only
2. The system shall accept browser requests only from the configured HTTPS address
3. The system shall apply sign-in throttling and request limits to each device's own address
4. If a client supplies a forwarded address itself, then the system shall ignore it
5. If any setting that LAN mode depends on is missing or unsafe, then the system shall refuse to start rather than run with weaker protection
6. While LAN access has not been explicitly allowed, the system shall be reachable only from the computer it runs on

### Requirement 3: Setup and certificate
**Objective:** As the operator, I want documented steps, so that I can set up and undo LAN access

#### Acceptance Criteria
1. The system shall start LAN mode with one command after the host name or address is configured
2. If the host name or address is not configured, then the system shall refuse to start LAN mode and say what to set
3. The documentation shall explain how to trust the certificate on a device, what that trust allows, and how to remove it
4. The system shall never copy the certificate authority's private key into the repository or send it to a device

### Requirement 4: Light on resources
**Objective:** As the operator of an 8 GB computer, I want LAN mode to be light, so that other work is not disturbed

#### Acceptance Criteria
1. LAN mode shall not require Docker or the AI assistant
2. While LAN mode is running, the system shall not run a file watcher or development server
3. By default the application server shall be limited to reading its own code and using its data folder, and shall not be able to start programs
4. Where the operator chooses a virtual machine, the application server and its database shall run in it with a fixed memory limit and without access to the operator's home folder

### Requirement 5: Authentication suited to a shared network
**Objective:** As a user on a shared network, I want sign-in to hold up against other devices on it, so that only I use my account

#### Acceptance Criteria
1. When a signed-in user gives their current password and a new one, the system shall change the password and end that user's other sessions
2. If repeated sign-in failures come from one device, then the system shall delay that device without locking the same account out on other devices
3. If failures for one name come from many devices, then the system shall still slow down further guesses for that name
4. The system shall record failed and successful sign-ins with the time, name and address, and never the password
5. While LAN mode is running, the system shall use a session cookie that only this host can set
6. The system shall let the operator end every session with one command
