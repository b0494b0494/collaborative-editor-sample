import React, { useEffect, useRef, useState } from 'react';
import { yUndoPluginKey } from 'y-prosemirror';
import { toRequestBlocks } from './blocks.js';
import { applyProposal, rebaseProposals } from './applyProposal.js';
import './AssistantPanel.css';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

const STOPPED_MESSAGES = {
  limit: 'The assistant reached a limit. The proposals below may be incomplete.',
  refusal: 'The assistant declined this request.',
  error: 'The assistant stopped early. The proposals below may be incomplete.',
};

function AssistantPanel({ editor }) {
  const [enabled, setEnabled] = useState(false);
  const [destination, setDestination] = useState(null);
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const [proposals, setProposals] = useState([]);
  const controllerRef = useRef(null);

  useEffect(() => {
    fetch(`${API_URL}/api/assistant`)
      .then((response) => response.json())
      .then((data) => {
        setEnabled(data.enabled === true);
        setDestination(data.destination);
      })
      .catch(() => setEnabled(false));
    // Leaving the document cancels a running request
    return () => controllerRef.current?.abort();
  }, []);

  if (!enabled || !editor) return null;

  const submit = async (event) => {
    event.preventDefault();
    const controller = new AbortController();
    controllerRef.current = controller;
    setRunning(true);
    setMessage('');
    setProposals([]);
    try {
      const response = await fetch(`${API_URL}/api/assistant/proposals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instruction, blocks: toRequestBlocks(editor.state.doc) }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setProposals(data.proposals.map((proposal) => ({ ...proposal, status: 'pending' })));
      const fallback = data.proposals.length === 0 ? 'No changes proposed.' : '';
      setMessage([STOPPED_MESSAGES[data.stopped], data.summary].filter(Boolean).join(' ') || fallback);
    } catch (error) {
      setMessage(error.name === 'AbortError' ? 'Cancelled.' : error.message || 'The request failed.');
    } finally {
      setRunning(false);
    }
  };

  const setStatus = (list, id, status) => list.map((p) => (p.id === id ? { ...p, status } : p));

  const accept = (proposal) => {
    const result = applyProposal(editor.state, proposal);
    if (result.status !== 'applied') {
      setProposals((list) => setStatus(list, proposal.id, result.status));
      return;
    }
    // Make each accepted proposal its own undo step
    const undoManager = yUndoPluginKey.getState(editor.state)?.undoManager;
    undoManager?.stopCapturing();
    editor.view.dispatch(result.tr);
    undoManager?.stopCapturing();
    setProposals((list) => setStatus(rebaseProposals(list, proposal, result.blockText), proposal.id, 'accepted'));
  };

  if (!open) {
    return (
      <button className="assistant-toggle" onClick={() => setOpen(true)}>
        AI assistant
      </button>
    );
  }

  return (
    <aside className="assistant-panel" aria-label="AI assistant">
      <div className="assistant-header">
        <strong>AI assistant</strong>
        <button onClick={() => setOpen(false)}>Close</button>
      </div>
      <p className="assistant-note">
        {destination
          ? `Asking sends the text of this document to an external AI service (${destination}).`
          : 'The model runs on the server computer. The document is not sent to an outside service.'}{' '}
        Nothing changes until you accept a proposal.
      </p>
      <form onSubmit={submit}>
        <textarea
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
          placeholder="e.g. Fix spelling mistakes"
          maxLength={2000}
          rows={3}
          aria-label="Instruction"
        />
        {running ? (
          <button type="button" onClick={() => controllerRef.current.abort()}>
            Cancel
          </button>
        ) : (
          <button type="submit" disabled={!instruction.trim()}>
            Suggest changes
          </button>
        )}
      </form>
      {running && <p role="status">Working…</p>}
      {message && <p role="status">{message}</p>}
      {proposals.map((p) => (
        <div key={p.id} className="assistant-proposal">
          <p>{p.reason}</p>
          {p.kind !== 'insert' && <del>{p.kind === 'replace' ? p.oldText : p.blockText}</del>}
          {p.kind !== 'delete' && <ins>{p.newText}</ins>}
          {p.status === 'pending' ? (
            <div className="assistant-actions">
              <button onClick={() => accept(p)}>Accept</button>
              <button onClick={() => setProposals((list) => setStatus(list, p.id, 'rejected'))}>Reject</button>
            </div>
          ) : (
            <em>{p.status === 'outdated' ? 'Outdated: the text changed' : p.status}</em>
          )}
        </div>
      ))}
    </aside>
  );
}

export default AssistantPanel;
