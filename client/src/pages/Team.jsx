import { useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useApi } from '../hooks/useApi.js';
import { Avatar, ErrorMessage, Field, Loading } from '../components/ui.jsx';

const EMPTY = { name: '', email: '', password: '', role: 'member' };

export default function Team() {
  const { user: me, isAdmin } = useAuth();
  const list = useApi(() => api('/users'), []);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const act = async (fn, success) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setNotice(success);
      list.reload({ silent: true });
    } catch (err) {
      setErrors(err.fieldErrors ? err.fieldErrors() : {});
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const add = (e) => {
    e.preventDefault();
    setErrors({});
    act(async () => {
      await api('/users', { method: 'POST', body: form });
      setForm(EMPTY);
    }, `${form.name} was added. Share their email and temporary password with them.`);
  };

  const remove = (u) => {
    if (!window.confirm(`Remove ${u.name}? They will be taken off all on-call rotations.`)) return;
    act(() => api(`/users/${u._id}`, { method: 'DELETE' }), `${u.name} was removed.`);
  };

  return (
    <div className="page">
      <div className="page-header"><h1>Team</h1></div>
      <ErrorMessage error={Object.keys(errors).length ? null : error} />
      {notice && <div className="alert alert-success">{notice}</div>}

      <div className="detail-grid">
        <section className="card flush">
          {!list.data && list.loading && <Loading />}
          <ErrorMessage error={list.error} onRetry={list.reload} />
          {list.data && (
            <table className="table">
              <thead><tr><th>Member</th><th>Email</th><th>Role</th>{isAdmin && <th />}</tr></thead>
              <tbody>
                {list.data.users.map((u) => (
                  <tr key={u._id}>
                    <td><span className="row"><Avatar name={u.name} />{u.name}{u._id === me._id && <span className="muted small">(you)</span>}</span></td>
                    <td className="muted">{u.email}</td>
                    <td>
                      {isAdmin && u._id !== me._id ? (
                        <select value={u.role} disabled={busy} aria-label={`Role for ${u.name}`}
                          onChange={(e) => act(() => api(`/users/${u._id}`, { method: 'PATCH', body: { role: e.target.value } }), `${u.name} is now ${e.target.value}.`)}>
                          <option value="member">member</option>
                          <option value="admin">admin</option>
                        </select>
                      ) : u.role}
                    </td>
                    {isAdmin && <td>{u._id !== me._id && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => remove(u)}>Remove</button>}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {isAdmin ? (
          <form className="card stack" onSubmit={add} noValidate>
            <h3>Add a team member</h3>
            <Field label="Name" error={errors.name}><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Email" error={errors.email}><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Temporary password" error={errors.password} hint="At least 8 characters">
              <input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="off" />
            </Field>
            <Field label="Role">
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                <option value="member">Member - respond to incidents, manage services</option>
                <option value="admin">Admin - also manage team, rotate keys, delete services</option>
              </select>
            </Field>
            <div><button type="submit" className="btn btn-primary" disabled={busy}>Add member</button></div>
          </form>
        ) : (
          <section className="card"><p className="muted">Only admins can add or remove team members.</p></section>
        )}
      </div>
    </div>
  );
}
