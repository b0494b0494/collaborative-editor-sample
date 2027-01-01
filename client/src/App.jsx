import React, { useState, useEffect } from 'react';
import Editor from './components/Editor';
import DocumentList from './components/DocumentList';
import SignIn from './auth/SignIn.jsx';
import ShareDialog from './auth/ShareDialog.jsx';
import PasswordDialog from './auth/PasswordDialog.jsx';
import { apiFetch, apiJson, SIGNED_OUT_EVENT } from './auth/api.js';
import './App.css';

function App() {
  // undefined while checking, null when signed out
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    const signedOut = () => setUser(null);
    window.addEventListener(SIGNED_OUT_EVENT, signedOut);
    apiJson('/api/auth/me').then(setUser).catch(signedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, signedOut);
  }, []);

  const signOut = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
  };

  if (user === undefined) return null;
  if (user === null) return <SignIn onSignIn={setUser} />;
  // Remounting per account drops everything the previous user had loaded
  return <Workspace key={user.name} user={user} onSignOut={signOut} />;
}

function Workspace({ user, onSignOut }) {
  const [currentDocId, setCurrentDocId] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [sharing, setSharing] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const current = documents.find((doc) => doc.id === currentDocId);

  const fetchDocuments = async () => {
    try {
      setDocuments(await apiJson('/api/documents'));
    } catch (error) {
      console.error('Failed to fetch documents:', error);
    }
  };

  useEffect(() => {
    fetchDocuments();
    // Documents shared by others appear when the window is used again
    window.addEventListener('focus', fetchDocuments);
    return () => window.removeEventListener('focus', fetchDocuments);
  }, []);

  const selectDocument = (id) => {
    setSharing(false);
    setCurrentDocId(id);
  };

  const createDocument = async () => {
    try {
      const doc = await apiJson('/api/documents', { method: 'POST', body: { title: `Document ${Date.now()}` } });
      selectDocument(doc.id);
      fetchDocuments();
    } catch (error) {
      console.error('Failed to create document:', error);
    }
  };

  const deleteDocument = async (id) => {
    try {
      await apiJson(`/api/documents/${id}`, { method: 'DELETE' });
      if (currentDocId === id) selectDocument(null);
      fetchDocuments();
    } catch (error) {
      console.error('Failed to delete document:', error);
    }
  };

  // The server closed the connection because the document is no longer available
  const leaveDocument = () => {
    selectDocument(null);
    fetchDocuments();
  };

  return (
    <div className="app">
      <div className="sidebar">
        <div className="sidebar-header">
          <h1>?? Collaborative Editor</h1>
          <button className="btn-primary" onClick={createDocument}>
            + New Document
          </button>
        </div>
        <DocumentList
          documents={documents}
          currentDocId={currentDocId}
          onSelectDoc={selectDocument}
          onDeleteDoc={deleteDocument}
        />
        <div className="account">
          <span>{user.name}</span>
          <button onClick={() => setChangingPassword(true)}>Password</button>
          <button onClick={onSignOut}>Sign out</button>
        </div>
      </div>
      {changingPassword && <PasswordDialog onClose={() => setChangingPassword(false)} />}
      <div className="main-content">
        {currentDocId ? (
          <>
            {current?.role === 'owner' && (
              <button className="share-toggle" onClick={() => setSharing(true)}>
                Share
              </button>
            )}
            {sharing && <ShareDialog docId={currentDocId} onClose={() => setSharing(false)} />}
            <Editor key={currentDocId} docId={currentDocId} userName={user.name} onUnavailable={leaveDocument} />
          </>
        ) : (
          <div className="empty-state">
            <h2>Select a document or create a new one to start editing</h2>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
