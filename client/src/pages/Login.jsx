import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { ErrorMessage, Field, Loading } from '../components/ui.jsx';

export default function Login() {
  const { user, login, register } = useAuth();
  const location = useLocation();
  const [setup, setSetup] = useState(null);
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/auth/setup-status')
      .then((s) => {
        setSetup(s);
        if (s.needsSetup) setMode('register');
      })
      .catch(setError);
  }, []);

  if (user) return <Navigate to={location.state?.from || '/'} replace />;

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setErrors({});
    try {
      if (mode === 'login') await login(form.email, form.password);
      else await register(form);
    } catch (err) {
      setErrors(err.fieldErrors ? err.fieldErrors() : {});
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const isRegister = mode === 'register';
  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="brand brand-dark"><span className="brand-mark">▲</span><span>IncidentHub</span></div>
        <p className="muted">Alert deduplication, on-call and incident response for your team.</p>

        {!setup && !error && <Loading />}
        {setup && (
          <>
            <h2>{setup.needsSetup ? 'Create the admin account' : isRegister ? 'Create an account' : 'Sign in'}</h2>
            {setup.needsSetup && <p className="small muted">This is a fresh install. The first account becomes the administrator.</p>}
            <form onSubmit={submit} className="stack" noValidate>
              {isRegister && (
                <Field label="Name" error={errors.name}>
                  <input value={form.name} onChange={set('name')} autoComplete="name" required />
                </Field>
              )}
              <Field label="Email" error={errors.email}>
                <input type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
              </Field>
              <Field label="Password" error={errors.password} hint={isRegister ? 'At least 8 characters' : undefined}>
                <input type="password" value={form.password} onChange={set('password')} autoComplete={isRegister ? 'new-password' : 'current-password'} required />
              </Field>
              <ErrorMessage error={Object.keys(errors).length ? null : error} />
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Please wait…' : isRegister ? 'Create account' : 'Sign in'}
              </button>
            </form>
            {!setup.needsSetup && setup.signupOpen && (
              <button type="button" className="btn btn-link" onClick={() => { setMode(isRegister ? 'login' : 'register'); setError(null); setErrors({}); }}>
                {isRegister ? 'Have an account? Sign in' : 'New here? Create an account'}
              </button>
            )}
            {!setup.needsSetup && !setup.signupOpen && <p className="small muted">Need access? Ask an admin to add you from the Team page.</p>}
          </>
        )}
        {!setup && error && <ErrorMessage error={error} />}
      </div>
    </div>
  );
}
