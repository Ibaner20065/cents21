-- Security Hardening Migration
-- Addresses:
--   1. Explicit REVOKE EXECUTE from PUBLIC/anon/authenticated on SECURITY DEFINER functions
--   2. Dedicated admin role for status-report arming + terminal report generations
--   3. Atomic PostgreSQL rate-limiting and login lockout functions

-- 1. Lock down existing functions (PostgreSQL grants EXECUTE to PUBLIC by default)
revoke all on function public.acquire_monitoring_lock(text, text, integer) from public, anon, authenticated;
grant execute on function public.acquire_monitoring_lock(text, text, integer) to service_role;

revoke all on function public.release_monitoring_lock(text, text) from public, anon, authenticated;
grant execute on function public.release_monitoring_lock(text, text) to service_role;

revoke all on function public.claim_one_time_status_report(text) from public, anon, authenticated;
grant execute on function public.claim_one_time_status_report(text) to service_role;

revoke all on function public.touch_updated_at() from public, anon, authenticated;
grant execute on function public.touch_updated_at() to service_role;

-- Safe default privileges for future functions in public schema
alter default privileges in schema public revoke all on functions from public, anon, authenticated;
alter default privileges in schema public grant execute on functions to service_role;

-- 2. Admin role on authorized_users + durable generations on one_time_status_reports
alter table public.authorized_users
  add column if not exists role text not null default 'viewer'
    check (role in ('admin', 'viewer'));

alter table public.one_time_status_reports
  add column if not exists generation integer not null default 1,
  add column if not exists idempotency_key text,
  add column if not exists armed_by_label text;

create unique index if not exists uq_one_time_status_reports_idempotency_key
  on public.one_time_status_reports (idempotency_key)
  where idempotency_key is not null;

create or replace function public.claim_next_armed_status_report()
returns table (
  id text,
  generation integer,
  idempotency_key text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.one_time_status_reports r
     set status = 'in_progress',
         started_at = now(),
         updated_at = now()
   where r.id = (
     select s.id
       from public.one_time_status_reports s
      where s.status = 'armed'
      order by s.armed_at asc nulls last, s.updated_at asc
      limit 1
      for update skip locked
   )
  returning r.id, r.generation, r.idempotency_key;
end;
$$;

revoke all on function public.claim_next_armed_status_report() from public, anon, authenticated;
grant execute on function public.claim_next_armed_status_report() to service_role;

-- 3. Atomic rate-limiting and lockout RPCs (row-level locking via SELECT ... FOR UPDATE)
create or replace function public.consume_rate_limit(
  p_key text,
  p_max_requests integer,
  p_window_seconds integer,
  p_now timestamptz default now()
)
returns table (
  allowed boolean,
  retry_after_seconds integer,
  current_count integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.otp_rate_limits%rowtype;
  v_elapsed integer;
begin
  insert into public.otp_rate_limits (key, window_start, request_count)
  values (p_key, p_now, 0)
  on conflict (key) do nothing;

  select *
    into v_row
    from public.otp_rate_limits
   where key = p_key
   for update;

  v_elapsed := floor(extract(epoch from (p_now - v_row.window_start)))::integer;

  if v_elapsed >= p_window_seconds or v_elapsed < 0 then
    update public.otp_rate_limits
       set window_start = p_now,
           request_count = 1
     where key = p_key;
    return query select true, 0, 1;
    return;
  end if;

  if v_row.request_count >= p_max_requests then
    return query select false, greatest(1, p_window_seconds - v_elapsed), v_row.request_count;
    return;
  end if;

  update public.otp_rate_limits
     set request_count = v_row.request_count + 1
   where key = p_key;

  return query select true, 0, v_row.request_count + 1;
end;
$$;

create or replace function public.check_lockout_remaining(
  p_key text,
  p_max_attempts integer,
  p_lockout_seconds integer,
  p_now timestamptz default now()
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.otp_rate_limits%rowtype;
  v_elapsed integer;
begin
  select *
    into v_row
    from public.otp_rate_limits
   where key = p_key;

  if not found or v_row.request_count < p_max_attempts then
    return 0;
  end if;

  v_elapsed := floor(extract(epoch from (p_now - v_row.window_start)))::integer;
  if v_elapsed >= p_lockout_seconds or v_elapsed < 0 then
    return 0;
  end if;

  return greatest(1, p_lockout_seconds - v_elapsed);
end;
$$;

create or replace function public.record_failed_login_attempt(
  p_key text,
  p_max_attempts integer,
  p_lockout_seconds integer,
  p_now timestamptz default now()
)
returns table (
  locked boolean,
  retry_after_seconds integer,
  attempts integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.otp_rate_limits%rowtype;
  v_elapsed integer;
  v_next_count integer;
  v_locked boolean;
begin
  insert into public.otp_rate_limits (key, window_start, request_count)
  values (p_key, p_now, 0)
  on conflict (key) do nothing;

  select *
    into v_row
    from public.otp_rate_limits
   where key = p_key
   for update;

  v_elapsed := floor(extract(epoch from (p_now - v_row.window_start)))::integer;

  if v_elapsed >= p_lockout_seconds or v_elapsed < 0 then
    v_next_count := 1;
    v_locked := v_next_count >= p_max_attempts;
    update public.otp_rate_limits
       set window_start = p_now,
           request_count = v_next_count
     where key = p_key;
    return query select v_locked, case when v_locked then p_lockout_seconds else 0 end, v_next_count;
    return;
  end if;

  v_next_count := v_row.request_count + 1;
  v_locked := v_next_count >= p_max_attempts;

  update public.otp_rate_limits
     set request_count = v_next_count,
         window_start = case when v_locked then p_now else v_row.window_start end
   where key = p_key;

  return query select v_locked, case when v_locked then p_lockout_seconds else 0 end, v_next_count;
end;
$$;

create or replace function public.clear_failed_login_attempts(
  p_key text,
  p_now timestamptz default now()
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.otp_rate_limits (key, window_start, request_count)
  values (p_key, p_now, 0)
  on conflict (key) do update
    set window_start = excluded.window_start,
        request_count = 0;
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer, timestamptz) to service_role;

revoke all on function public.check_lockout_remaining(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.check_lockout_remaining(text, integer, integer, timestamptz) to service_role;

revoke all on function public.record_failed_login_attempt(text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.record_failed_login_attempt(text, integer, integer, timestamptz) to service_role;

revoke all on function public.clear_failed_login_attempts(text, timestamptz) from public, anon, authenticated;
grant execute on function public.clear_failed_login_attempts(text, timestamptz) to service_role;
