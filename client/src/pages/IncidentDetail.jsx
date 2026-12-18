import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useApi } from '../hooks/useApi.js';
import { Avatar, Empty, ErrorMessage, Field, Loading, SeverityBadge, StatusBadge } from '../components/ui.jsx';
import { formatDateTime, formatDuration, SEVERITIES, timeAgo } from '../utils/format.js';

const EVENT_ICONS = {
  triggered: '🚨', acknowledged: '👀', resolved: '✅', reopened: '↩️', assigned: '👤', note: '💬',
  escalated: '⏫', severity_changed: '⚠️', postmortem: '📝', notification_failed: '📵',
};

function Postmortem({ incident, onSaved }) {
  const pm = incident.postmortem;
  const hasPm = Boolean(pm?.updatedAt);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const [newItem, setNewItem] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const startEdit = () => {
    setForm({
      summary: pm?.summary || '',
      rootCause: pm?.rootCause || '',
      resolution: pm?.resolution || '',
      actionItems: (pm?.actionItems || []).map(({ text, done }) => ({ text, done })),
    });
    setEditing(true);
  };

  const save = async (data) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api(`/incidents/${incident._id}/postmortem`, { method: 'PUT', body: data }));
      setEditing(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const toggleItem = (idx) => {
    const items = pm.actionItems.map(({ text, done }, i) => ({ text, done: i === idx ? !done : done }));
    save({ summary: pm.summary, rootCause: pm.rootCause, resolution: pm.resolution, actionItems: items });
  };

  if (!editing) {
    return (
      <section className="card">
        <div className="card-header">
          <h3>Post-mortem</h3>
          <button type="button" className="btn btn-sm" onClick={startEdit}>{hasPm ? 'Edit' : 'Write post-mortem'}</button>
        </div>
        <ErrorMessage error={error} />
        {!hasPm && <p className="muted">Capture what happened, why, and what will prevent it from happening again.</p>}
        {hasPm && (
          <div className="pm">
            {pm.summary && <><h4>Summary</h4><p className="prewrap">{pm.summary}</p></>}
            {pm.rootCause && <><h4>Root cause</h4><p className="prewrap">{pm.rootCause}</p></>}
            {pm.resolution && <><h4>Resolution</h4><p className="prewrap">{pm.resolution}</p></>}
            {pm.actionItems?.length > 0 && (
              <>
                <h4>Action items</h4>
                <ul className="checklist">
                  {pm.actionItems.map((item, idx) => (
                    <li key={item._id || idx}>
                      <label><input type="checkbox" checked={item.done} disabled={busy} onChange={() => toggleItem(idx)} /> <span className={item.done ? 'done' : ''}>{item.text}</span></label>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="small muted">Last updated {formatDateTime(pm.updatedAt)}{pm.updatedBy ? ` by ${pm.updatedBy.name}` : ''}</p>
          </div>
        )}
      </section>
    );
  }

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const addItem = () => {
    if (!newItem.trim()) return;
    setForm({ ...form, actionItems: [...form.actionItems, { text: newItem.trim(), done: false }] });
    setNewItem('');
  };

  return (
    <section className="card">
      <h3>Post-mortem</h3>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save(form); }}>
        <Field label="Summary"><textarea rows={3} value={form.summary} onChange={set('summary')} placeholder="What happened and what was the impact?" /></Field>
        <Field label="Root cause"><textarea rows={3} value={form.rootCause} onChange={set('rootCause')} placeholder="Why did it happen?" /></Field>
        <Field label="Resolution"><textarea rows={2} value={form.resolution} onChange={set('resolution')} placeholder="How was it fixed?" /></Field>
        <div className="field">
          <span className="field-label">Action items</span>
          <ul className="checklist">
            {form.actionItems.map((item, idx) => (
              <li key={idx}>
                <span>{item.text}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm({ ...form, actionItems: form.actionItems.filter((_, i) => i !== idx) })}>Remove</button>
              </li>
            ))}
          </ul>
          <div className="row">
            <input value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="e.g. Add an alert on connection pool usage"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addItem(); } }} />
            <button type="button" className="btn" onClick={addItem}>Add</button>
          </div>
        </div>
        <ErrorMessage error={error} />
        <div className="row">
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save post-mortem'}</button>
          <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      </form>
    </section>
  );
}

export default function IncidentDetail() {
  const { id } = useParams();
  const detail = useApi(() => api(`/incidents/${id}`), [id], { interval: 15000 });
  const users = useApi(() => api('/users'), []);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);

  const run = async (label, fn) => {
    setBusy(label);
    setActionError(null);
    try {
      detail.setData(await fn());
    } catch (err) {
      setActionError(err);
      detail.reload({ silent: true });
    } finally {
      setBusy(null);
    }
  };

  if (!detail.data) {
    return <div className="page">{detail.loading ? <Loading /> : <ErrorMessage error={detail.error} onRetry={detail.reload} />}</div>;
  }

  const { incident, events } = detail.data;
  const post = (path, body) => () => api(`/incidents/${id}/${path}`, { method: 'POST', body });
  const patch = (body) => () => api(`/incidents/${id}`, { method: 'PATCH', body });
  const isOpen = incident.status !== 'resolved';

  const submitNote = async (e) => {
    e.preventDefault();
    if (!note.trim()) return;
    await run('note', post('notes', { message: note.trim() }));
    setNote('');
  };

  return (
    <div className="page">
      <div className="breadcrumbs"><Link to="/incidents">Incidents</Link> / #{incident.number}</div>
      <div className="incident-head">
        <div>
          <div className="row wrap">
            <SeverityBadge severity={incident.severity} />
            <StatusBadge status={incident.status} />
            {incident.escalationLevel > 0 && <span className="badge badge-outline">escalated ×{incident.escalationLevel}</span>}
            {incident.autoResolved && <span className="badge badge-outline">auto-resolved</span>}
          </div>
          <h1>#{incident.number} {incident.title}</h1>
          <div className="muted">
            {incident.service ? <Link to={`/services/${incident.service._id}`}>{incident.service.name}</Link> : 'deleted service'}
            {incident.source && <> · source <code>{incident.source}</code></>}
            {' · '}triggered {timeAgo(incident.triggeredAt)}
          </div>
        </div>
        <div className="row wrap actions">
          {incident.status === 'triggered' && (
            <button type="button" className="btn btn-warning" disabled={!!busy} onClick={() => run('ack', post('acknowledge'))}>
              {busy === 'ack' ? 'Acknowledging…' : 'Acknowledge'}
            </button>
          )}
          {isOpen && (
            <button type="button" className="btn btn-success" disabled={!!busy} onClick={() => run('resolve', post('resolve', {}))}>
              {busy === 'resolve' ? 'Resolving…' : 'Resolve'}
            </button>
          )}
          {!isOpen && (
            <button type="button" className="btn" disabled={!!busy} onClick={() => run('reopen', post('reopen'))}>Reopen</button>
          )}
        </div>
      </div>
      <ErrorMessage error={actionError} />

      <div className="detail-grid">
        <div className="stack">
          {incident.description && (
            <section className="card"><h3>Description</h3><p className="prewrap">{incident.description}</p></section>
          )}

          <section className="card">
            <h3>Timeline</h3>
            <ol className="timeline">
              {events.map((ev) => (
                <li key={ev._id} className={`tl-${ev.type}`}>
                  <span className="tl-icon" aria-hidden="true">{EVENT_ICONS[ev.type] || '•'}</span>
                  <div>
                    <div className={ev.type === 'note' ? 'tl-note prewrap' : ''}>
                      {ev.type === 'note' && <strong>{ev.actor?.name || 'Someone'}: </strong>}
                      {ev.message}
                    </div>
                    <div className="muted small" title={new Date(ev.createdAt).toLocaleString()}>{formatDateTime(ev.createdAt)}</div>
                  </div>
                </li>
              ))}
            </ol>
            <form className="note-form" onSubmit={submitNote}>
              <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add an update for the team… (what you checked, what you found)" maxLength={5000} />
              <button type="submit" className="btn" disabled={busy === 'note' || !note.trim()}>{busy === 'note' ? 'Posting…' : 'Add note'}</button>
            </form>
          </section>

          {!isOpen && <Postmortem incident={incident} onSaved={detail.setData} />}
        </div>

        <aside className="stack">
          <section className="card">
            <h3>Details</h3>
            <Field label="Assignee">
              <select value={incident.assignee?._id || ''} disabled={!!busy || !users.data}
                onChange={(e) => run('assign', patch({ assignee: e.target.value || null }))}>
                <option value="">Unassigned</option>
                {users.data?.users.map((u) => <option key={u._id} value={u._id}>{u.name}</option>)}
              </select>
            </Field>
            <Field label="Severity">
              <select value={incident.severity} disabled={!!busy} onChange={(e) => run('severity', patch({ severity: e.target.value }))}>
                {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <dl className="facts">
              <dt>Triggered</dt><dd>{formatDateTime(incident.triggeredAt)}</dd>
              <dt>Acknowledged</dt>
              <dd>{incident.acknowledgedAt
                ? <>{formatDateTime(incident.acknowledgedAt)} <span className="muted">({formatDuration(new Date(incident.acknowledgedAt) - new Date(incident.triggeredAt))}{incident.acknowledgedBy ? `, ${incident.acknowledgedBy.name}` : ''})</span></>
                : '—'}</dd>
              <dt>Resolved</dt>
              <dd>{incident.resolvedAt
                ? <>{formatDateTime(incident.resolvedAt)} <span className="muted">({formatDuration(new Date(incident.resolvedAt) - new Date(incident.triggeredAt))})</span></>
                : '—'}</dd>
              <dt>Alerts</dt><dd>{incident.alertCount} <span className="muted">(last {timeAgo(incident.lastAlertAt)})</span></dd>
              {isOpen && incident.nextEscalationAt && <><dt>Escalates</dt><dd>{formatDateTime(incident.nextEscalationAt)}</dd></>}
            </dl>
          </section>

          <section className="card">
            <h3>Recent alerts</h3>
            {!incident.recentAlerts?.length && <Empty title="No raw alerts stored" />}
            <ul className="alert-list">
              {[...(incident.recentAlerts || [])].reverse().map((a, idx) => (
                <li key={idx}>
                  <div className="row"><SeverityBadge severity={a.severity} /><span className="small">{formatDateTime(a.receivedAt)}</span></div>
                  <div className="small">{a.title}</div>
                  {a.details && (
                    <details><summary className="small muted">payload</summary><pre>{JSON.stringify(a.details, null, 2)}</pre></details>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {incident.assignee && (
            <section className="card row"><Avatar name={incident.assignee.name} /><div><div>{incident.assignee.name}</div><div className="muted small">{incident.assignee.email}</div></div></section>
          )}
        </aside>
      </div>
    </div>
  );
}
