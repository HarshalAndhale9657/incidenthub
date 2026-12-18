import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useApi } from '../hooks/useApi.js';
import { Empty, ErrorMessage, Field, Loading } from '../components/ui.jsx';

export default function Services() {
  const navigate = useNavigate();
  const list = useApi(() => api('/services'), []);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: '', description: '' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const { service, apiKey } = await api('/services', { method: 'POST', body: form });
      // Hand the one-time key to the detail page so it can be shown and copied.
      navigate(`/services/${service._id}`, { state: { apiKey } });
    } catch (err) {
      setErrors(err.fieldErrors());
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-header">
        <h1>Services</h1>
        <button type="button" className="btn btn-primary" onClick={() => setShowForm((v) => !v)}>{showForm ? 'Cancel' : 'New service'}</button>
      </div>
      <p className="muted">
        A service is anything you monitor (an API, a database, a worker). Each service gets its own integration key,
        on-call rotation, escalation timeout and chat notifications.
      </p>

      {showForm && (
        <form className="card stack" onSubmit={create} noValidate>
          <h3>New service</h3>
          <Field label="Name" error={errors.name} hint="e.g. payment-api, orders-db, email-worker">
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />
          </Field>
          <Field label="Description" error={errors.description}>
            <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What does it do, who owns it?" />
          </Field>
          <ErrorMessage error={Object.keys(errors).length ? null : error} />
          <div><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Creating…' : 'Create service'}</button></div>
        </form>
      )}

      <ErrorMessage error={list.error} onRetry={list.reload} />
      {!list.data && list.loading && <Loading />}
      {list.data && list.data.services.length === 0 && !showForm && (
        <Empty title="No services yet">Create a service to get an integration key for your monitoring tools.</Empty>
      )}
      <div className="service-grid">
        {list.data?.services.map((s) => (
          <Link key={s._id} to={`/services/${s._id}`} className="card service-card">
            <div className="row between">
              <strong>{s.name}</strong>
              {s.openIncidents > 0
                ? <span className="badge sev-critical">{s.openIncidents} open</span>
                : <span className="badge status-resolved">healthy</span>}
            </div>
            <div className="muted small">{s.description || 'No description'}</div>
            <div className="small">On call: <strong>{s.currentOnCall?.name || 'nobody'}</strong></div>
            <div className="muted small">
              Key <code>{s.apiKeyPrefix}…</code> · escalate after {s.ackTimeoutMinutes ? `${s.ackTimeoutMinutes} min` : 'never'}
              {s.webhook?.url ? ` · ${s.webhook.kind} alerts on` : ''}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
