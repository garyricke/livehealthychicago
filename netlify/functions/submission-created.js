// Netlify event function — fires automatically on every Netlify Forms submission.
//
// 1. Writes the submission into the Supabase `submissions` table so the admin
//    dashboard (/submissions) can read them all in one place.
// 2. Emails through Resend (from websiteformrequests.com) for the forms listed in
//    RESEND_FORMS. The older forms (contact, celebrate, portal-signup,
//    whats-your-why, why-chi) still notify through their Netlify email hooks, so
//    they're left out here to avoid double emails. New forms go through Resend
//    because since Nov 3, 2026 Netlify notifications can only reach team members.
// 3. Sends a portal sign-up its confirmation email (the portal page promises one).
//    PORTAL_CONFIRM_LIVE gates it: if set to false, only ORBIS-TEST sign-ups get it.
//
// Environment variables (Netlify UI, never committed):
//   SUPABASE_URL, SUPABASE_SERVICE_KEY   Supabase insert (service role)
//   RESEND_API_KEY                       sending key for websiteformrequests.com
//   FORM_COPY_TO   (optional)            web team's copy of each notification; also the
//                                        only recipient of ORBIS-TEST submissions

const FROM = 'Live Healthy Chicago Website <forms@websiteformrequests.com>';
const SITE = 'livehealthychi.com';
const LHC = 'LiveHealthyChi@uchicagomedicine.org'; // shared team inbox (confirmed 2026-06-23)

const RESEND_FORMS = {
  'resource-suggestion': [LHC],
};
const SUBJECT_LABEL = {
  'resource-suggestion': 'New portal resource suggestion',
};

// On since 2026-12-15 (wording reviewed at the 12/1 check-in). Set to false to pause it.
const PORTAL_CONFIRM_LIVE = true;
const PORTAL_PASSWORD = 'lhcpartners2026'; // already shown on the portal's confirmation screen

// A submission whose name starts with this goes only to FORM_COPY_TO (live end-to-end tests).
const TEST_MARKER = 'ORBIS-TEST';
const HIDDEN = new Set(['ip', 'user_agent', 'referrer', 'bot-field', 'form-name']);

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const isFile = (v) => v && typeof v === 'object' && typeof v.url === 'string';
const isEmail = (v) => typeof v === 'string' && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(v.trim());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const titleCase = (n) => String(n).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

async function saveToSupabase(payload) {
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error('missing SUPABASE_URL / SUPABASE_SERVICE_KEY');

  const data = Object.assign({}, payload.data || {});
  delete data['bot-field'];
  delete data['ip'];

  const res = await fetch(`${SUPABASE_URL}/rest/v1/submissions`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      // Upsert on netlify_id so re-deliveries / backfills don't duplicate.
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({
      netlify_id: payload.id || null,
      form_name: payload.form_name || 'unknown',
      submitted_at: payload.created_at || null,
      data,
    }),
  });
  if (!res.ok) throw new Error('supabase insert failed: ' + (await res.text()));
}

function rowsFrom(payload) {
  const data = payload.data || {};
  const fields = payload.ordered_human_fields || [];
  const names = [...new Set([...fields.map((f) => f.name), ...Object.keys(data)])].filter((n) => !HIDDEN.has(n));
  const titles = Object.fromEntries(fields.map((f) => [f.name, f.title]));
  return names.map((name) => {
    const value = data[name];
    const label = String(titles[name] || titleCase(name)).replace(/\s+/g, ' ').trim();
    if (isFile(value)) return { label, file: value };
    if (value == null || value === '') return null;
    return { label, value: Array.isArray(value) ? value.join(', ') : String(value) };
  }).filter(Boolean);
}

function notificationEmail(payload) {
  const form = payload.form_name || 'form';
  const data = payload.data || {};
  const rows = rowsFrom(payload);
  const who = String(data.name || data.email || 'Website visitor').replace(/\s+/g, ' ').trim();
  const subject = `${SUBJECT_LABEL[form] || `New ${titleCase(form)} submission`}: ${who}`.slice(0, 200);
  const replyNote = isEmail(data.email) ? 'Reply to this email to answer them directly.' : 'No email was given.';
  const show = (r) => (r.file ? `${r.file.filename || 'File'} (attached, and in Netlify Forms)` : r.value);

  const htmlRows = rows.map((r) => `
    <tr>
      <td valign="top" style="padding:10px 16px 10px 0;border-top:1px solid #dce3ed;color:#4a5568;font-size:14px;width:140px">${esc(r.label)}</td>
      <td valign="top" style="padding:10px 0;border-top:1px solid #dce3ed;color:#1a2535;font-size:15px;white-space:pre-wrap">${esc(show(r))}</td>
    </tr>`).join('');

  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:24px;background:#ffffff;font-family:Arial,Helvetica,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
    <tr><td style="font-size:20px;font-weight:bold;color:#1B365D;padding-bottom:16px">${esc(subject)}</td></tr>
    <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${htmlRows}</table></td></tr>
    <tr><td style="padding-top:20px;border-top:1px solid #dce3ed;color:#4a5568;font-size:13px">
      Sent from the ${esc(titleCase(form))} form on ${SITE}. ${replyNote} To add it to the portal, sign in at ${SITE}/portal as admin.
    </td></tr>
  </table>
</body></html>`;
  const text = [subject, '', ...rows.map((r) => `${r.label}: ${show(r)}`), '', `Sent from the ${titleCase(form)} form on ${SITE}. ${replyNote}`].join('\n');
  const attachments = rows.filter((r) => r.file).map((r) => ({ path: r.file.url, filename: r.file.filename || 'attachment' }));
  return { subject, html, text, attachments, replyTo: isEmail(data.email) ? data.email.trim() : undefined };
}

function portalConfirmEmail(payload) {
  const data = payload.data || {};
  const first = String(data.name || '').replace(TEST_MARKER, '').trim().split(/\s+/)[0] || 'there';
  const subject = 'Welcome to the Live Healthy Chicago partner portal';
  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:24px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#1a2535">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
    <tr><td style="padding-bottom:18px"><img src="https://res.cloudinary.com/dsbllwpbh/image/upload/f_png,q_auto,w_360/lhc-brand/logo-live-healthy-chicago" width="180" alt="Live Healthy Chicago" style="display:block"></td></tr>
    <tr><td style="font-size:16px;line-height:1.6">
      <p style="margin:0 0 14px">Hi ${esc(first)},</p>
      <p style="margin:0 0 14px">Thanks for joining the Live Healthy Chicago partner portal. It has clinical tools, CHW resources and a social media kit you can use in your&nbsp;work.</p>
      <p style="margin:0 0 6px">Keep this email so you have the password handy:</p>
    </td></tr>
    <tr><td style="padding:6px 0 18px">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#1B365D" style="background:#1B365D;border-radius:10px;padding:14px 22px;color:#ffffff;font-size:13px">
        PORTAL PASSWORD<br><span style="font-size:22px;font-weight:bold;letter-spacing:2px;color:#ffffff">${PORTAL_PASSWORD}</span>
      </td></tr></table>
    </td></tr>
    <tr><td style="padding-bottom:20px">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#E5202F" style="background:#E5202F;border-radius:10px;padding:13px 24px">
        <a href="https://${SITE}/portal" style="color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px"><font color="#ffffff">Open the portal →</font></a>
      </td></tr></table>
    </td></tr>
    <tr><td style="font-size:15px;line-height:1.6">
      <p style="margin:0 0 14px">Have a resource partners should see? <a href="https://${SITE}/suggest" style="color:#1B365D">Suggest it here</a>.</p>
      <p style="margin:0">Questions? Just reply to this email.<br>The Live Healthy Chicago team</p>
    </td></tr>
  </table>
</body></html>`;
  const text = `Hi ${first},\n\nThanks for joining the Live Healthy Chicago partner portal. It has clinical tools, CHW resources and a social media kit you can use in your work.\n\nPortal password: ${PORTAL_PASSWORD}\nOpen the portal: https://${SITE}/portal\n\nHave a resource partners should see? Suggest it at https://${SITE}/suggest\n\nQuestions? Just reply to this email.\nThe Live Healthy Chicago team`;
  return { subject, html, text, attachments: [], replyTo: LHC };
}

async function resendPost(body, idempotencyKey, apiKey) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const detail = await res.text();
    if (res.status === 429 && attempt < 4) { await sleep(1000 * attempt); continue; }
    throw new Error(`Resend ${res.status}: ${detail.slice(0, 300)}`);
  }
}

async function sendTo(to, email, payload, apiKey, kind) {
  const body = {
    from: FROM, to: [to], subject: email.subject, html: email.html, text: email.text,
    ...(email.replyTo ? { reply_to: email.replyTo } : {}),
    tags: [{ name: 'form', value: String(payload.form_name || 'unknown').replace(/[^\w-]/g, '_') }],
  };
  const key = `${payload.id}-${kind}-${to}`;
  if (!email.attachments.length) return resendPost(body, key, apiKey);
  try {
    return await resendPost({ ...body, attachments: email.attachments }, `${key}-a`, apiKey);
  } catch (err) {
    console.error(`Attachment send failed for ${to}, retrying without it: ${err.message}`);
    return resendPost(body, key, apiKey);
  }
}

exports.handler = async (event) => {
  let payload;
  try {
    payload = (JSON.parse(event.body || '{}')).payload;
  } catch (e) {
    return { statusCode: 400, body: 'bad body' };
  }
  if (!payload) return { statusCode: 400, body: 'no payload' };

  const problems = [];
  try { await saveToSupabase(payload); } catch (e) { problems.push(e.message); console.error(e.message); }

  const form = payload.form_name;
  const data = payload.data || {};
  const copyTo = isEmail(process.env.FORM_COPY_TO) ? process.env.FORM_COPY_TO.trim() : null;
  const isTest = String(data.name || '').startsWith(TEST_MARKER);
  const jobs = [];

  if (RESEND_FORMS[form]) {
    const email = notificationEmail(payload);
    const list = isTest ? [copyTo].filter(Boolean) : [...RESEND_FORMS[form], copyTo].filter(Boolean);
    for (const to of list) jobs.push({ to, email, kind: 'notify' });
  }
  if (form === 'portal-signup' && isEmail(data.email) && (PORTAL_CONFIRM_LIVE || isTest)) {
    jobs.push({ to: data.email.trim(), email: portalConfirmEmail(payload), kind: 'confirm' });
  }

  if (jobs.length) {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      problems.push('RESEND_API_KEY is not set: email NOT sent');
      console.error(problems[problems.length - 1]);
    } else {
      for (const j of jobs) {
        try {
          const { id } = await sendTo(j.to, j.email, payload, apiKey, j.kind);
          console.log(`${form} #${payload.number} ${j.kind}: accepted for ${j.to} (${id})`);
        } catch (err) {
          problems.push(`${j.kind} to ${j.to}: ${err.message}`);
          console.error(`${form} #${payload.number} ${j.kind}: FAILED for ${j.to}: ${err.message}`);
        }
        await sleep(600);
      }
    }
  }

  return problems.length ? { statusCode: 500, body: problems.join(' | ') } : { statusCode: 200, body: 'ok' };
};
