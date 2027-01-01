import React, { useState } from 'react';
import { apiJson } from './api.js';
import './Auth.css';

function PasswordDialog({ onClose }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setFailed(next !== repeat);
    if (next !== repeat) return setMessage('The new passwords do not match');
    try {
      await apiJson('/api/auth/password', { method: 'POST', body: { current, next } });
      setCurrent('');
      setNext('');
      setRepeat('');
      setMessage('Password changed. Other devices have been signed out.');
    } catch (err) {
      setFailed(true);
      setMessage(err.message);
    }
  };

  const field = (label, value, onChange, autoComplete) => (
    <label>
      {label}
      <input type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} required />
    </label>
  );

  return (
    <aside className="share-dialog" aria-label="Change password">
      <div className="share-header">
        <strong>Change password</strong>
        <button onClick={onClose}>Close</button>
      </div>
      <form className="password-form" onSubmit={submit}>
        {field('Current password', current, setCurrent, 'current-password')}
        {field('New password (12 or more)', next, setNext, 'new-password')}
        {field('Repeat new password', repeat, setRepeat, 'new-password')}
        <button type="submit">Change</button>
      </form>
      {message && <p role={failed ? 'alert' : 'status'}>{message}</p>}
    </aside>
  );
}

export default PasswordDialog;
