-- CEnT@HOME Availability Monitor - Initial Supabase Schema
-- Run this in Supabase SQL Editor or via Supabase CLI migrations.

create extension if not exists pgcrypto;

-- 1. Authorized users (phone numbers allowed to request OTP & access dashboard)
create table if not exists public.authorized_users (
  id uuid primary key default gen_random_uuid(),
  phone_number text not null unique,
  label text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_authorized_users_active_phone
  on public.authorized_users (phone_number)
  where is_active = true;

-- 2. OTP challenges (hashed codes only; never plaintext)
create table if not exists public.otp_challenges (
  id uuid primary key default gen_random_uuid(),
  phone_number text not null,
  code_hash text not null,
  salt text not null,
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  expires_at timestamptz not null,
  last_sent_at timestamptz not null default now(),
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_otp_challenges_phone_created
  on public.otp_challenges (phone_number, created_at desc);

-- 3. Persistent rate limits for OTP requests / verification across serverless invocations
create table if not exists public.otp_rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  request_count integer not null default 1
);

-- 4. Monitored target dates
create table if not exists public.monitored_dates (
  id uuid primary key default gen_random_uuid(),
  date date not null unique,
  test_type text not null default 'CEnT@HOME',
  is_enabled boolean not null default true,
  current_status text not null default 'UNKNOWN'
    check (current_status in ('AVAILABLE', 'UNAVAILABLE', 'FULLY_BOOKED', 'NOT_LISTED', 'UNKNOWN')),
  matched_university text,
  matched_seats text,
  matched_booking_deadline date,
  matched_raw_state text,
  matched_entries jsonb not null default '[]'::jsonb,
  last_successful_check timestamptz,
  last_checked_at timestamptz,
  next_scheduled_check timestamptz,
  consecutive_failures integer not null default 0,
  next_retry_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Monitoring check logs
create table if not exists public.monitoring_logs (
  id uuid primary key default gen_random_uuid(),
  monitored_date_id uuid not null references public.monitored_dates(id) on delete cascade,
  status text not null
    check (status in ('AVAILABLE', 'UNAVAILABLE', 'FULLY_BOOKED', 'NOT_LISTED', 'UNKNOWN', 'FAILED')),
  response_code integer,
  error_message text,
  details jsonb,
  checked_at timestamptz not null default now()
);

create index if not exists idx_monitoring_logs_date_checked
  on public.monitoring_logs (monitored_date_id, checked_at desc);

-- 6. Confirmed availability transition events
create table if not exists public.availability_events (
  id uuid primary key default gen_random_uuid(),
  monitored_date_id uuid not null references public.monitored_dates(id) on delete cascade,
  idempotency_key text not null unique,
  previous_status text not null,
  new_status text not null,
  detected_at timestamptz not null default now(),
  notification_status text not null default 'pending'
    check (notification_status in ('pending', 'sent', 'failed', 'retry_scheduled')),
  matched_summary jsonb
);

create index if not exists idx_availability_events_date_detected
  on public.availability_events (monitored_date_id, detected_at desc);

-- 7. Individual SMS message logs (3 messages per recipient per event)
create table if not exists public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  availability_event_id uuid not null references public.availability_events(id) on delete cascade,
  recipient_phone text not null,
  message_number integer not null check (message_number between 1 and 3),
  provider_message_id text,
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'failed', 'retry_scheduled')),
  retry_count integer not null default 0,
  next_retry_at timestamptz,
  sent_at timestamptz,
  error_message text,
  created_at timestamptz not null default now(),
  constraint uq_notification_event_recipient_msg unique (availability_event_id, recipient_phone, message_number)
);

create index if not exists idx_notification_logs_retry
  on public.notification_logs (status, next_retry_at)
  where status in ('pending', 'retry_scheduled');

-- 8. Distributed concurrency lock table
create table if not exists public.monitoring_locks (
  lock_key text primary key,
  holder_id text not null,
  expires_at timestamptz not null,
  acquired_at timestamptz not null default now()
);

-- Atomic lock acquisition RPC
create or replace function public.acquire_monitoring_lock(
  p_lock_key text,
  p_holder_id text,
  p_ttl_seconds integer default 120
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_acquired boolean := false;
begin
  insert into public.monitoring_locks (lock_key, holder_id, expires_at, acquired_at)
  values (p_lock_key, p_holder_id, now() + make_interval(secs => p_ttl_seconds), now())
  on conflict (lock_key) do update
    set holder_id = excluded.holder_id,
        expires_at = excluded.expires_at,
        acquired_at = excluded.acquired_at
    where public.monitoring_locks.expires_at < now()
       or public.monitoring_locks.holder_id = excluded.holder_id;

  select (holder_id = p_holder_id and expires_at >= now())
    into v_acquired
    from public.monitoring_locks
    where lock_key = p_lock_key;

  return coalesce(v_acquired, false);
end;
$$;

-- Atomic lock release RPC
create or replace function public.release_monitoring_lock(
  p_lock_key text,
  p_holder_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.monitoring_locks
  where lock_key = p_lock_key
    and holder_id = p_holder_id;
end;
$$;

-- Keep updated_at current on monitored_dates
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_monitored_dates_updated_at on public.monitored_dates;
create trigger trg_monitored_dates_updated_at
  before update on public.monitored_dates
  for each row
  execute function public.touch_updated_at();

-- Enable Row Level Security on ALL tables (deny-all for anon/authenticated; server uses service_role)
alter table public.authorized_users enable row level security;
alter table public.otp_challenges enable row level security;
alter table public.otp_rate_limits enable row level security;
alter table public.monitored_dates enable row level security;
alter table public.monitoring_logs enable row level security;
alter table public.availability_events enable row level security;
alter table public.notification_logs enable row level security;
alter table public.monitoring_locks enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function public.acquire_monitoring_lock(text, text, integer) to service_role;
grant execute on function public.release_monitoring_lock(text, text) to service_role;
grant execute on function public.touch_updated_at() to service_role;
