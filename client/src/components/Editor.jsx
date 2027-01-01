import React, { useEffect, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import AssistantPanel from '../assistant/AssistantPanel';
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

function Editor({ docId }) {
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [session, setSession] = useState(null);

  useEffect(() => {
    const ydoc = new Y.Doc();
    const wsUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:1234';
    const provider = new WebsocketProvider(wsUrl, `?doc=${encodeURIComponent(docId)}`, ydoc);
    const user = {
      name: `User ${Math.random().toString(36).slice(2, 8)}`,
      color: `#${Math.floor(Math.random() * 0x1000000).toString(16).padStart(6, '0')}`,
    };

    provider.on('status', (event) => setConnectionStatus(event.status));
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
