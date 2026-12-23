// /api/ad-event — first-party visit counts for the Meta ad pilot (the /start landing page).
//
// Meta's pixel was ruled out (health-related landing page), so the page counts three things itself:
//   landing     someone opened /start (once per browser session per ad)
//   free_check  they tapped a "find a free blood pressure check" button
//   form        they submitted the "What's your why" form
//
// POST {event, page, lang, utm_source, utm_medium, utm_campaign, utm_content}  → 204, anyone (the page)
//   Stored: the event, page, language, the four utm_* values and the time. No IP address, no cookie,
//   no user agent, nothing a visitor typed. Unknown events are refused.
// GET  → summary for /ads (counts only, never a row). Opens with either
//   - the team password, sent as header X-LHC-Team and checked here against its SHA-256
//     (the same hash the gated team pages use), so partners like Jonah can see the counts, or
//   - the Supabase admin session (Authorization: Bearer <access_token>), as on /submissions.
//
// Test visits: tag them utm_campaign=orbis_test; the summary leaves them out.
//
// Table ad_events (scripts/ad-events.sql): RLS on with no policies, so only this function
// (service role) can read or write it.
//
// Netlify env (already set for the other functions): SUPABASE_URL, SUPABASE_SERVICE_KEY

import crypto from "node:crypto";

const ADMIN_EMAIL = "admin@livehealthychi.com";
// SHA-256 of the team password (same value as CLAUDE.md and the gated pages; the password itself is never in the repo)
const TEAM_HASH = "279b8fbaf4bcc0cd38315426d9a523c6b12370c9d241d0b8fcff4eb276b9f37e";
const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_KEY;
const EVENTS = new Set(["landing", "free_check", "form"]);
const PAGES = new Set(["start"]);

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const H = () => ({ apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" });

// utm values: printable text only, at most 80 characters, empty → null
const clean = (v) => {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 80);
  return s || null;
};

function isTeam(req) {
  const pw = req.headers.get("x-lhc-team") || "";
  if (!pw || pw.length > 200) return false;
  const got = crypto.createHash("sha256").update(pw).digest();
  return crypto.timingSafeEqual(got, Buffer.from(TEAM_HASH, "hex"));
}

async function isAdmin(req) {
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!tok) return false;
  const res = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${tok}` } });
  if (!res.ok) return false;
  const u = await res.json().catch(() => ({}));
  return (u.email || "").toLowerCase() === ADMIN_EMAIL;
}

async function record(req) {
  const raw = await req.text();
  if (raw.length > 2000) return new Response(null, { status: 413 });
  let b;
  try { b = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
  if (!b || !EVENTS.has(b.event)) return new Response(null, { status: 400 });
  const row = {
    event: b.event,
    page: PAGES.has(b.page) ? b.page : null,
    lang: b.lang === "es" ? "es" : b.lang === "en" ? "en" : null,
    utm_source: clean(b.utm_source),
    utm_medium: clean(b.utm_medium),
    utm_campaign: clean(b.utm_campaign),
    utm_content: clean(b.utm_content),
  };
  const res = await fetch(`${SB}/rest/v1/ad_events`, {
    method: "POST",
    headers: { ...H(), Prefer: "return=minimal" },
    body: JSON.stringify(row),
  });
  if (!res.ok) {
    console.error("ad_events insert failed", res.status, (await res.text()).slice(0, 300));
    return new Response(null, { status: 502 });
  }
  return new Response(null, { status: 204 });
}

// Every row, newest first, in pages of 1,000 (PostgREST's default cap).
async function allRows() {
  const out = [];
  for (let from = 0; from < 200000; from += 1000) {
    const res = await fetch(
      `${SB}/rest/v1/ad_events?select=created_at,event,lang,utm_source,utm_medium,utm_campaign,utm_content&order=created_at.desc`,
      { headers: { ...H(), Range: `${from}-${from + 999}` } }
    );
    if (!res.ok) throw new Error(`database: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

const blank = () => ({ landing: 0, free_check: 0, form: 0 });
function bump(map, key, ev, extra) {
  if (!map.has(key)) map.set(key, { ...extra, ...blank() });
  map.get(key)[ev]++;
}
// Chicago calendar day, e.g. 2026-12-23
const dayOf = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

async function summary() {
  const rows = (await allRows()).filter((r) => !/^orbis[_-]?test/i.test(r.utm_campaign || ""));
  const total = blank(), byAd = new Map(), bySource = new Map(), byDay = new Map();
  for (const r of rows) {
    if (!EVENTS.has(r.event)) continue;
    total[r.event]++;
    const fromAd = r.utm_medium === "paid_social" || !!r.utm_campaign;
    const ad = fromAd ? r.utm_content || "(no ad name)" : "Not from an ad";
    const lang = r.lang || "";
    bump(byAd, `${ad}|${lang}`, r.event, { ad, lang, from_ad: fromAd });
    const src = fromAd ? (r.utm_source || "(unknown)") : "Not from an ad";
    bump(bySource, src, r.event, { source: src });
    bump(byDay, dayOf(r.created_at), r.event, { day: dayOf(r.created_at) });
  }
  return {
    total,
    first: rows.length ? rows[rows.length - 1].created_at : null,
    last: rows.length ? rows[0].created_at : null,
    by_ad: [...byAd.values()].sort((a, b) => (b.from_ad - a.from_ad) || (b.landing - a.landing)),
    by_source: [...bySource.values()].sort((a, b) => b.landing - a.landing),
    by_day: [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)),
  };
}

export default async (req) => {
  if (!SB || !KEY) return json({ error: "SUPABASE_URL / SUPABASE_SERVICE_KEY are not set on this site" }, 500);
  try {
    if (req.method === "POST") return await record(req);
    if (req.method === "GET") {
      if (!isTeam(req) && !(await isAdmin(req))) return json({ error: "Wrong password." }, 401);
      return json(await summary());
    }
    return new Response(null, { status: 405 });
  } catch (e) {
    console.error(e);
    return json({ error: String(e.message || e) }, 500);
  }
};

export const config = { path: "/api/ad-event" };
