-- Newsletter groups (added 2026-12-15): label contacts so an email can go to just CHWs or just clinicians.
-- Run once in Supabase > SQL Editor (project "Live Healthy Chicago Resources"). Safe to run again.
-- Values used by netlify/functions/newsletter.mjs: 'chw', 'clinician'. No label = only gets "Everyone" emails.
alter table nl_contacts add column if not exists groups text[] not null default '{}';
notify pgrst, 'reload schema';
