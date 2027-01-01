import React, { useState } from 'react';
import { apiJson } from './api.js';
import './Auth.css';

function SignIn({ onSignIn }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    try {
      onSignIn(await apiJson('/api/auth/login', { method: 'POST', body: { name, password } }));
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <form className="sign-in" onSubmit={submit}>
      <h1>Collaborative Editor</h1>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" required />
      </label>
      <label>
        Password
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit">Sign in</button>
    </form>
  );
}

export default SignIn;
