import React, { useEffect, useState } from 'react';
import { apiJson } from './api.js';
import './Auth.css';

function ShareDialog({ docId, onClose }) {
  const [names, setNames] = useState([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const path = `/api/documents/${encodeURIComponent(docId)}/shares`;

  const request = async (url, options) => {
    setError('');
    try {
      setNames(await apiJson(url, options));
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    }
  };

  useEffect(() => {
    request(path);
  }, [path]);

  const add = async (event) => {
    event.preventDefault();
    if (await request(path, { method: 'POST', body: { name: name.trim() } })) setName('');
  };

  return (
    <aside className="share-dialog" aria-label="Share document">
      <div className="share-header">
        <strong>Shared with</strong>
        <button onClick={onClose}>Close</button>
      </div>
      {names.length === 0 && <p>Only you</p>}
      <ul>
        {names.map((user) => (
          <li key={user}>
            {user}
            <button onClick={() => request(`${path}/${encodeURIComponent(user)}`, { method: 'DELETE' })}>Remove</button>
          </li>
        ))}
      </ul>
      <form onSubmit={add}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="User name" aria-label="User name" />
        <button type="submit" disabled={!name.trim()}>
          Share
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
    </aside>
  );
}

export default ShareDialog;
