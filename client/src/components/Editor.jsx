import React, { useEffect, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import AssistantPanel from '../assistant/AssistantPanel';
import { apiFetch, WS_URL } from '../auth/api.js';
import './Editor.css';

// Mounted only once the Yjs document and provider exist, so the editor can never
// be bound to a stale or temporary document
function CollaborativeContent({ ydoc, provider, user }) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        history: false, // Yjs handles history
      }),
      Placeholder.configure({
        placeholder: 'Start typing... Use / for commands',
      }),
      Collaboration.configure({
        document: ydoc,
      }),
      CollaborationCursor.configure({ provider, user }),
    ],
    editorProps: {
      attributes: {
        class: 'tiptap-editor',
      },
    },
  });

  return (
    <>
      <EditorContent editor={editor} />
      <AssistantPanel editor={editor} />
    </>
  );
}

function Editor({ docId, userName, onUnavailable }) {
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [session, setSession] = useState(null);

  useEffect(() => {
    const ydoc = new Y.Doc();
    // BroadcastChannel would sync tabs directly, skipping the server's access check
    const provider = new WebsocketProvider(WS_URL, `?doc=${encodeURIComponent(docId)}`, ydoc, { disableBc: true });
    const user = {
      name: userName,
      color: `#${Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, '0')}`,
    };

    provider.on('status', (event) => setConnectionStatus(event.status));
    provider.on('connection-close', (event) => {
      if (event?.code === 4404) {
        provider.shouldConnect = false;
        onUnavailable();
      } else {
        // A 401 answer to this request returns the app to the sign-in form
        apiFetch('/api/auth/me').catch(() => {});
      }
    });
    setSession({ ydoc, provider, user });

    return () => {
      provider.destroy();
      ydoc.destroy();
    };
  }, [docId]);

  return (
    <div className="editor-container">
      <div className="editor-header">
        <div className="doc-info">
          <h2>Document: {docId}</h2>
          <span className={`status ${connectionStatus}`}>
            {connectionStatus === 'connected' ? '?? Connected' : '?? Connecting...'}
          </span>
        </div>
      </div>
      <div className="editor-wrapper">
        <div className="editor-content">
          {session ? (
            <CollaborativeContent key={session.ydoc.clientID} {...session} />
          ) : (
            <div style={{ padding: '40px', textAlign: 'center', color: '#666' }}>
              Connecting to server...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default Editor;
