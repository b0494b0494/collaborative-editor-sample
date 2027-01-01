# Product

A real-time collaborative rich text editor (Notion-like), used as a sample application.

## Core capabilities
- Several people edit the same document at once, with visible cursors
- Documents are created, listed, deleted, and saved automatically

## Principles
- Editing must never depend on optional features (cache, AI) being available
- Keep resource use low: the app shares the developer's machine with other work
- People sign in with accounts the operator creates; every document operation checks access
- Without HTTPS in front of it, the app is for localhost use only
