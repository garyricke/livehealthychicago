-- Visit counts for the Meta ad pilot, written by netlify/functions/ad-event.mjs.
-- Run once in the Supabase SQL editor. Safe to run again.
-- No personal data: the event, page, language, the ad's utm_* values and the time.
create table if not exists ad_events (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  event        text not null check (event in ('landing', 'free_check', 'form')),
  page         text,
  lang         text,
  utm_source   text,
  utm_medium   text,
  utm_campaign text,
  utm_content  text
);
create index if not exists ad_events_created_at on ad_events (created_at);

-- RLS on with no policies: the browser can't read or write it; only the function (service role) can.
alter table ad_events enable row level security;

notify pgrst, 'reload schema';
