-- migrate:up
-- Brings the schema in line with the API's Store port (apps/api/src/adapters/store.ts).

alter table devices add column revoked boolean not null default false;

-- Payments webhook idempotency.
create table processed_events (
  event_id text primary key,
  processed_at timestamptz not null default now()
);

-- Insertion order, used to break ties between rows with the same created_at ("newest first").
alter table leads add column seq bigint generated always as identity;
alter table profiles add column seq bigint generated always as identity;
alter table devices add column seq bigint generated always as identity;
alter table subscriptions add column seq bigint generated always as identity;
alter table admin_actions add column seq bigint generated always as identity;
alter table admin_notes add column seq bigint generated always as identity;

create index leads_created_at_idx on leads (created_at desc, seq desc);
create index admin_actions_target_idx on admin_actions (target_user, created_at desc);
create index usage_daily_date_idx on usage_daily (date);

-- migrate:down
drop index usage_daily_date_idx, admin_actions_target_idx, leads_created_at_idx;
alter table admin_notes drop column seq;
alter table admin_actions drop column seq;
alter table subscriptions drop column seq;
alter table devices drop column seq;
alter table profiles drop column seq;
alter table leads drop column seq;
drop table processed_events;
alter table devices drop column revoked;
