const env = require('../config/env');
const { logEvent } = require('./timeline');

const SEVERITY_ICON = { critical: '🔴', high: '🟠', medium: '🟡', low: '🔵' };
const KIND_LABEL = { triggered: 'TRIGGERED', escalated: 'ESCALATED', resolved: 'RESOLVED', test: 'TEST' };

function incidentUrl(incident) {
  const base = env.APP_URL.replace(/\/$/, '');
  return incident._id === 'test' ? base : `${base}/incidents/${incident._id}`;
}

/** Builds the request body for each supported webhook flavour. */
function buildPayload(webhookKind, eventKind, incident, serviceName) {
  const icon = eventKind === 'resolved' ? '✅' : SEVERITY_ICON[incident.severity] || '⚪';
  const text = `${icon} [${KIND_LABEL[eventKind] || eventKind}] #${incident.number ?? '-'} ${incident.title}\n`
    + `Service: ${serviceName} · Severity: ${incident.severity} · Status: ${incident.status}\n${incidentUrl(incident)}`;

  if (webhookKind === 'discord') return { content: text };
  if (webhookKind === 'generic') {
    return {
      event: eventKind,
      incident: {
        id: String(incident._id),
        number: incident.number,
        title: incident.title,
        severity: incident.severity,
        status: incident.status,
        service: serviceName,
        url: incidentUrl(incident),
      },
    };
  }
  return { text }; // Slack incoming webhooks (and Mattermost / Google Chat) accept { text }
}

/** POSTs a JSON payload to a webhook. Never throws; resolves to { ok, error }. */
async function sendWebhook(url, payload) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { ok: false, error: `webhook responded with HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.name === 'TimeoutError' ? 'webhook timed out after 5s' : err.message };
  }
}

/** Sends an incident notification to the service's chat webhook, if one is configured. */
async function notify(service, incident, eventKind) {
  const url = service.webhook && service.webhook.url;
  if (!url) return { ok: true, skipped: true };
  const result = await sendWebhook(url, buildPayload(service.webhook.kind, eventKind, incident, service.name));
  if (!result.ok) {
    await logEvent(incident._id, 'notification_failed', `Could not send ${eventKind} notification: ${result.error}`);
  }
  return result;
}

/** Fire-and-forget variant for request paths, so a slow webhook never delays an API response. */
function notifyInBackground(service, incident, eventKind) {
  notify(service, incident, eventKind).catch((err) => console.error('[notifier]', err));
}

module.exports = { notify, notifyInBackground, sendWebhook, buildPayload };
