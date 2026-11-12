-- migrate:up
create extension if not exists citext;

create type lead_status as enum ('pending', 'confirmed', 'invited', 'joined', 'unsubscribed');
create type plan as enum ('none', 'byok', 'on_device');
create type account_status as enum ('active', 'suspended', 'deleted');
create type user_role as enum ('user', 'admin');
create type subscription_status as enum ('active', 'past_due', 'cancelled', 'refunded');

create table leads (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique,
  name text,
  use_case text,
  mac_chip text,
  mac_ram text,
  utm_source text,
  utm_campaign text,
  referrer text,
  consent_at timestamptz not null,
  status lead_status not null default 'pending',
  confirm_token text unique,
  invite_code text unique,
  invited_at timestamptz,
  created_at timestamptz not null default now()
);

create table profiles (
  user_id text primary key, -- Firebase UID
  email citext not null unique,
  lead_id uuid references leads (id),
  plan plan not null default 'none',
  trial_started_at timestamptz,
  trial_ends_at timestamptz,
  trial_extended_days int not null default 0,
  role user_role not null default 'user',
  status account_status not null default 'active',
  comp_until timestamptz,
  notes_count int not null default 0,
  created_at timestamptz not null default now()
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references profiles (user_id),
  provider text not null,
  provider_customer_id text,
  provider_subscription_id text unique,
  status subscription_status not null,
  plan text not null,
  price int,
  currency text,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table devices (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references profiles (user_id),
  device_hash text not null,
  mac_chip text,
  ram_gb int,
  os_version text,
  app_version text,
  model_tier text,
  trial_used boolean not null default false,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, device_hash)
);
create index devices_device_hash_idx on devices (device_hash);

create table feedback (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references profiles (user_id),
  rating int check (rating between 1 and 5),
  text text,
  approved_by_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table admin_actions (
  id uuid primary key default gen_random_uuid(),
  admin_id text not null references profiles (user_id),
  action text not null,
  target_user text references profiles (user_id),
  reason text,
  payload jsonb not null default '{}', -- { before, after }
  created_at timestamptz not null default now()
);

create table admin_notes (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references profiles (user_id),
  admin_id text not null references profiles (user_id),
  text text not null,
  created_at timestamptz not null default now()
);

create table usage_daily (
  user_id text not null references profiles (user_id),
  date date not null,
  tasks int not null default 0,
  failures int not null default 0,
  local_tasks int not null default 0,
  byok_tasks int not null default 0,
  primary key (user_id, date)
);

-- migrate:down
drop table usage_daily, admin_notes, admin_actions, feedback, devices, subscriptions, profiles, leads;
drop type subscription_status, user_role, account_status, plan, lead_status;
