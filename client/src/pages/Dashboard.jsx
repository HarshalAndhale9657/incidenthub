import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useApi } from '../hooks/useApi.js';
import { Empty, ErrorMessage, Loading, SeverityBadge, StatusBadge } from '../components/ui.jsx';
import { formatDuration, SEVERITIES, timeAgo } from '../utils/format.js';

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function Stat({ label, value, sub, tone }) {
  return (
    <div className={`stat ${tone ? `stat-${tone}` : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

function IncidentsChart({ perDay }) {
  const max = Math.max(1, ...perDay.map((d) => d.incidents));
  return (
    <div className="chart" role="img" aria-label="Incidents per day">
      {perDay.map((d) => (
        <div key={d.date} className="chart-col" title={`${d.date}: ${d.incidents} incident(s)`}>
          <div className="chart-bar" style={{ height: `${(d.incidents / max) * 100}%` }} />
        </div>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const [days, setDays] = useState(30);
  const stats = useApi(() => api('/stats', { query: { days, tz: TZ } }), [days], { interval: 30000 });
  const open = useApi(() => api('/incidents', { query: { status: 'open', limit: 10 } }), [], { interval: 15000 });

  const s = stats.data;
  return (
    <div className="page">
      <div className="page-header">
        <h1>Dashboard</h1>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Time range">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </div>

      <ErrorMessage error={stats.error} onRetry={stats.reload} />
      {!s && stats.loading && <Loading />}
      {s && (
        <>
          <div className="stats-grid">
            <Stat label="Open incidents" value={s.open.total} sub={`${s.open.triggered} unacknowledged`} tone={s.open.triggered ? 'danger' : undefined} />
            <Stat label="Critical open" value={s.open.bySeverity.critical} tone={s.open.bySeverity.critical ? 'danger' : undefined} />
            <Stat label="MTTA" value={formatDuration(s.window.mttaMs)} sub="mean time to acknowledge" />
            <Stat label="MTTR" value={formatDuration(s.window.mttrMs)} sub="mean time to resolve" />
            <Stat
              label="Noise reduction"
              value={`${Math.round(s.window.noiseReduction * 100)}%`}
              sub={`${s.window.alerts} alerts → ${s.window.incidents} incidents`}
              tone="good"
            />
          </div>

          <div className="grid-2">
            <section className="card">
              <h3>Incidents per day</h3>
              <IncidentsChart perDay={s.perDay} />
              <div className="chart-axis muted small"><span>{s.perDay[0]?.date}</span><span>{s.perDay.at(-1)?.date}</span></div>
            </section>
            <section className="card">
              <h3>Noisiest services</h3>
              {s.perService.length === 0 ? <Empty title="No incidents in this period" /> : (
                <table className="table compact">
                  <thead><tr><th>Service</th><th>Incidents</th><th>Alerts</th><th>Open</th><th>MTTR</th></tr></thead>
                  <tbody>
                    {s.perService.map((row) => (
                      <tr key={row.serviceId}>
                        <td><Link to={`/incidents?service=${row.serviceId}&status=all`}>{row.name}</Link></td>
                        <td>{row.incidents}</td>
                        <td>{row.alerts}</td>
                        <td>{row.open}</td>
                        <td>{formatDuration(row.mttrMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>
        </>
      )}

      <section className="card">
        <div className="card-header">
          <h3>Open incidents</h3>
          <div className="sev-summary">
            {s && SEVERITIES.map((sev) => <span key={sev}><SeverityBadge severity={sev} /> {s.open.bySeverity[sev]}</span>)}
          </div>
          <Link to="/incidents" className="btn btn-sm">View all</Link>
        </div>
        <ErrorMessage error={open.error} onRetry={open.reload} />
        {!open.data && open.loading && <Loading />}
        {open.data && open.data.items.length === 0 && <Empty title="All clear 🎉">No open incidents right now.</Empty>}
        {open.data && open.data.items.length > 0 && (
          <ul className="incident-list">
            {open.data.items.map((i) => (
              <li key={i._id}>
                <Link to={`/incidents/${i._id}`} className="incident-row">
                  <SeverityBadge severity={i.severity} />
                  <span className="incident-title">#{i.number} {i.title}</span>
                  <span className="muted small">{i.service?.name}</span>
                  <StatusBadge status={i.status} />
                  <span className="muted small nowrap">{timeAgo(i.triggeredAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
