import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useApi } from '../hooks/useApi.js';
import { CopyButton, ErrorMessage, Field, Loading } from '../components/ui.jsx';
import { formatDateTime, toDateInput } from '../utils/format.js';

const ORIGIN = window.location.origin;

function toForm(s) {
  return {
    name: s.name,
    description: s.description || '',
    ackTimeoutMinutes: s.ackTimeoutMinutes,
    rotationPeriodDays: s.rotationPeriodDays,
    rotationStart: toDateInput(s.rotationStart),
    onCall: s.onCall.map((u) => u._id),
    webhook: { url: s.webhook?.url || '', kind: s.webhook?.kind || 'slack' },
  };
}

function Integration({ apiKey }) {
  const key = apiKey || '<YOUR_API_KEY>';
  const url = `${ORIGIN}/api/ingest`;
  const curl = `curl -X POST ${url} \\
  -H "X-API-Key: ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"High error rate on /checkout","severity":"critical","source":"checkout-1"}'`;
  const resolve = `curl -X POST ${url} \\
  -H "X-API-Key: ${key}" -H "Content-Type: application/json" \\
  -d '{"action":"resolve","title":"High error rate on /checkout","source":"checkout-1"}'`;
  const alertmanager = `receivers:
  - name: incidenthub
    webhook_configs:
      - url: ${url}
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials: ${key}`;

  const [tab, setTab] = useState('curl');
  const snippets = { curl, resolve, alertmanager };
  return (
    <section className="card">
      <h3>Send alerts to this service</h3>
      <p className="small muted">
        POST JSON to <code>{url}</code> with the service key. Alerts with the same title + source (or the same <code>dedupKey</code>)
        are grouped into one open incident. Prometheus Alertmanager and Grafana webhooks are understood natively, including resolve notifications.
      </p>
      <div className="tabs small-tabs">
        {[['curl', 'Trigger (curl)'], ['resolve', 'Resolve (curl)'], ['alertmanager', 'Alertmanager']].map(([k, label]) => (
          <button key={k} type="button" className={`tab${tab === k ? ' active' : ''}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      <div className="code-block">
        <pre>{snippets[tab]}</pre>
        <CopyButton text={snippets[tab]} />
      </div>
      <p className="small muted">
        Grafana: add a <em>Webhook</em> contact point with this URL and an <code>Authorization: Bearer</code> header set to the key.
        Fields: <code>title</code> (required), <code>severity</code> (critical/high/medium/low, or warning/error/info…), <code>source</code>, <code>dedupKey</code>, <code>description</code>, <code>details</code>, <code>action</code> (trigger/resolve).
      </p>
    </section>
  );
}

export default function ServiceDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { isAdmin } = useAuth();
  const svc = useApi(() => api(`/services/${id}`), [id]);
  const users = useApi(() => api('/users'), []);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const [newKey, setNewKey] = useState(location.state?.apiKey || null);
  const [addUser, setAddUser] = useState('');

  useEffect(() => {
    if (svc.data) setForm(toForm(svc.data.service));
  }, [svc.data]);

  // Drop the one-time key from history state so a refresh does not keep showing it.
  useEffect(() => {
    if (location.state?.apiKey) navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);

  if (!svc.data || !form) {
    return <div className="page">{svc.loading ? <Loading /> : <ErrorMessage error={svc.error} onRetry={svc.reload} />}</div>;
  }
  const service = svc.data.service;
  const userById = Object.fromEntries((users.data?.users || []).map((u) => [u._id, u]));
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const act = async (label, fn, success) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (success) setNotice(success);
    } catch (err) {
      setErrors(err.fieldErrors ? err.fieldErrors() : {});
      setError(err);
    } finally {
      setBusy(null);
    }
  };

  const save = (e) => {
    e.preventDefault();
    setErrors({});
    act('save', async () => {
      const body = {
        ...form,
        ackTimeoutMinutes: Number(form.ackTimeoutMinutes),
        rotationPeriodDays: Number(form.rotationPeriodDays),
        rotationStart: form.rotationStart ? new Date(`${form.rotationStart}T00:00:00`).toISOString() : undefined,
      };
      const res = await api(`/services/${id}`, { method: 'PATCH', body });
      svc.setData(res);
    }, 'Settings saved.');
  };

  const move = (idx, dir) => {
    const list = [...form.onCall];
    const [item] = list.splice(idx, 1);
    list.splice(idx + dir, 0, item);
    setForm({ ...form, onCall: list });
  };

  const rotateKey = () => {
    if (!window.confirm('Rotate the key? Integrations using the current key will stop working immediately.')) return;
    act('rotate', async () => {
      const res = await api(`/services/${id}/rotate-key`, { method: 'POST' });
      setNewKey(res.apiKey);
      svc.reload({ silent: true });
    });
  };

  const remove = () => {
    if (!window.confirm(`Delete ${service.name} and all of its incidents? This cannot be undone.`)) return;
    act('delete', async () => {
      await api(`/services/${id}`, { method: 'DELETE' });
      navigate('/services');
    });
  };

  return (
    <div className="page">
      <div className="breadcrumbs"><Link to="/services">Services</Link> / {service.name}</div>
      <div className="page-header">
        <h1>{service.name}</h1>
        <Link className="btn" to={`/incidents?service=${service._id}&status=all`}>View incidents ({service.openIncidents} open)</Link>
      </div>

      {newKey && (
        <div className="alert alert-key">
          <div>
            <strong>Integration key - copy it now.</strong> For security it is stored hashed and will not be shown again.
            <div className="code-inline"><code>{newKey}</code><CopyButton text={newKey} /></div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNewKey(null)}>Done</button>
        </div>
      )}
      <ErrorMessage error={Object.keys(errors).length ? null : error} />
      {notice && <div className="alert alert-success">{notice}</div>}

      <div className="detail-grid">
        <form className="stack" onSubmit={save} noValidate>
          <section className="card stack">
            <h3>General</h3>
            <Field label="Name" error={errors.name}><input value={form.name} onChange={set('name')} /></Field>
            <Field label="Description" error={errors.description}><input value={form.description} onChange={set('description')} /></Field>
          </section>

          <section className="card stack">
            <h3>On-call &amp; escalation</h3>
            <p className="small muted">
              New incidents are assigned to whoever is on call. If nobody acknowledges within the timeout, the incident escalates
              to the next person in the rotation (up to 3 times) and the chat channel is re-notified.
            </p>
            <div className="field">
              <span className="field-label">Rotation order</span>
              {form.onCall.length === 0 && <span className="muted small">Nobody is on call - incidents will be unassigned.</span>}
              <ol className="rotation">
                {form.onCall.map((uid, idx) => (
                  <li key={uid}>
                    <span>{userById[uid]?.name || service.onCall.find((u) => u._id === uid)?.name || 'Unknown user'}
                      {service.currentOnCall?._id === uid && <span className="badge status-acknowledged">on call now</span>}
                    </span>
                    <span className="row">
                      <button type="button" className="btn btn-ghost btn-sm" disabled={idx === 0} onClick={() => move(idx, -1)} aria-label="Move up">↑</button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={idx === form.onCall.length - 1} onClick={() => move(idx, 1)} aria-label="Move down">↓</button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm({ ...form, onCall: form.onCall.filter((u) => u !== uid) })}>Remove</button>
                    </span>
                  </li>
                ))}
              </ol>
              <div className="row">
                <select value={addUser} onChange={(e) => setAddUser(e.target.value)} aria-label="Add person to rotation">
                  <option value="">Add a person…</option>
                  {users.data?.users.filter((u) => !form.onCall.includes(u._id)).map((u) => <option key={u._id} value={u._id}>{u.name}</option>)}
                </select>
                <button type="button" className="btn" disabled={!addUser} onClick={() => { setForm({ ...form, onCall: [...form.onCall, addUser] }); setAddUser(''); }}>Add</button>
              </div>
              {errors.onCall && <span className="field-error">{errors.onCall}</span>}
            </div>
            <div className="grid-3">
              <Field label="Shift length (days)" error={errors.rotationPeriodDays}>
                <input type="number" min={1} max={90} value={form.rotationPeriodDays} onChange={set('rotationPeriodDays')} />
              </Field>
              <Field label="Rotation starts" error={errors.rotationStart}>
                <input type="date" value={form.rotationStart} onChange={set('rotationStart')} />
              </Field>
              <Field label="Escalate after (min)" error={errors.ackTimeoutMinutes} hint="0 disables escalation">
                <input type="number" min={0} max={1440} value={form.ackTimeoutMinutes} onChange={set('ackTimeoutMinutes')} />
              </Field>
            </div>
            {service.nextHandoffAt && <p className="small muted">Next hand-off: {formatDateTime(service.nextHandoffAt)}</p>}
          </section>

          <section className="card stack">
            <h3>Chat notifications</h3>
            <p className="small muted">Posts to Slack, Discord or any webhook when an incident is triggered, escalated or resolved.</p>
            <div className="grid-3">
              <Field label="Type">
                <select value={form.webhook.kind} onChange={(e) => setForm({ ...form, webhook: { ...form.webhook, kind: e.target.value } })}>
                  <option value="slack">Slack (incoming webhook)</option>
                  <option value="discord">Discord webhook</option>
                  <option value="generic">Generic JSON</option>
                </select>
              </Field>
              <div className="span-2">
                <Field label="Webhook URL" error={errors['webhook.url']}>
                  <input value={form.webhook.url} onChange={(e) => setForm({ ...form, webhook: { ...form.webhook, url: e.target.value } })} placeholder="https://hooks.slack.com/services/…" />
                </Field>
              </div>
            </div>
            <div>
              <button type="button" className="btn btn-sm" disabled={!service.webhook?.url || !!busy}
                onClick={() => act('test', () => api(`/services/${id}/test-notification`, { method: 'POST' }), 'Test notification sent.')}>
                {busy === 'test' ? 'Sending…' : 'Send test notification'}
              </button>
              {!service.webhook?.url && <span className="small muted"> Save a webhook URL first.</span>}
            </div>
          </section>

          <div className="row">
            <button type="submit" className="btn btn-primary" disabled={!!busy}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
            <button type="button" className="btn btn-ghost" onClick={() => { setForm(toForm(service)); setErrors({}); }}>Reset</button>
          </div>
        </form>

        <aside className="stack">
          <Integration apiKey={newKey} />
          <section className="card stack">
            <h3>Integration key</h3>
            <div className="small">Current key starts with <code>{service.apiKeyPrefix}…</code></div>
            {isAdmin ? (
              <div><button type="button" className="btn btn-sm" onClick={rotateKey} disabled={!!busy}>Rotate key</button></div>
            ) : <div className="small muted">Only admins can rotate keys.</div>}
          </section>
          {isAdmin && (
            <section className="card stack danger-zone">
              <h3>Danger zone</h3>
              <div className="small muted">Deletes the service, its incidents and their timelines.</div>
              <div><button type="button" className="btn btn-danger btn-sm" onClick={remove} disabled={!!busy}>Delete service</button></div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
