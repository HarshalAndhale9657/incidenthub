import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useApi } from '../hooks/useApi.js';
import { Empty, ErrorMessage, Loading, SeverityBadge, StatusBadge } from '../components/ui.jsx';
import { SEVERITIES, timeAgo } from '../utils/format.js';

const STATUS_TABS = [
  { value: 'open', label: 'Open' },
  { value: 'triggered', label: 'Triggered' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];

export default function Incidents() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const status = params.get('status') || 'open';
  const severity = params.get('severity') || '';
  const service = params.get('service') || '';
  const assignee = params.get('assignee') || '';
  const q = params.get('q') || '';
  const page = Number(params.get('page') || 1);
  const [search, setSearch] = useState(q);

  const update = (changes) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v); else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };

  // Debounce the search box into the URL.
  useEffect(() => {
    if (search === q) return undefined;
    const t = setTimeout(() => update({ q: search.trim() }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const services = useApi(() => api('/services'), []);
  const list = useApi(
    () => api('/incidents', {
      query: { status: status === 'all' ? undefined : status, severity, service, assignee, q, page, limit: 25 },
    }),
    [status, severity, service, assignee, q, page],
    { interval: 15000 },
  );

  return (
    <div className="page">
      <div className="page-header"><h1>Incidents</h1></div>

      <div className="tabs" role="tablist">
        {STATUS_TABS.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={status === t.value}
            className={`tab${status === t.value ? ' active' : ''}`} onClick={() => update({ status: t.value === 'open' ? '' : t.value })}>
            {t.label}
          </button>
        ))}
      </div>

      <div className="filters">
        <input type="search" placeholder="Search title or #number" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search incidents" />
        <select value={severity} onChange={(e) => update({ severity: e.target.value })} aria-label="Severity">
          <option value="">All severities</option>
          {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={service} onChange={(e) => update({ service: e.target.value })} aria-label="Service">
          <option value="">All services</option>
          {services.data?.services.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
        </select>
        <select value={assignee} onChange={(e) => update({ assignee: e.target.value })} aria-label="Assignee">
          <option value="">Anyone</option>
          <option value="me">Assigned to me</option>
          <option value="none">Unassigned</option>
        </select>
      </div>

      <ErrorMessage error={list.error} onRetry={list.reload} />
      {!list.data && list.loading && <Loading />}
      {list.data && list.data.items.length === 0 && (
        <Empty title="No incidents match these filters">
          Incidents are created automatically when a monitoring tool sends alerts to a service&apos;s integration URL.
        </Empty>
      )}
      {list.data && list.data.items.length > 0 && (
        <div className="card flush">
          <table className="table clickable">
            <thead>
              <tr><th>#</th><th>Severity</th><th>Title</th><th>Service</th><th>Status</th><th>Assignee</th><th>Alerts</th><th>Triggered</th></tr>
            </thead>
            <tbody>
              {list.data.items.map((i) => (
                <tr key={i._id} onClick={() => navigate(`/incidents/${i._id}`)}>
                  <td className="muted">{i.number}</td>
                  <td><SeverityBadge severity={i.severity} /></td>
                  <td><Link to={`/incidents/${i._id}`} onClick={(e) => e.stopPropagation()}>{i.title}</Link></td>
                  <td>{i.service?.name || <span className="muted">deleted</span>}</td>
                  <td><StatusBadge status={i.status} /></td>
                  <td>{i.assignee?.name || <span className="muted">—</span>}</td>
                  <td>{i.alertCount}</td>
                  <td className="nowrap muted">{timeAgo(i.triggeredAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && list.data.pages > 1 && (
        <div className="pagination">
          <button type="button" className="btn btn-sm" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>← Previous</button>
          <span className="muted small">Page {list.data.page} of {list.data.pages} · {list.data.total} incidents</span>
          <button type="button" className="btn btn-sm" disabled={page >= list.data.pages} onClick={() => update({ page: String(page + 1) })}>Next →</button>
        </div>
      )}
    </div>
  );
}
