-- One-Time Scheduled SMS Status Report state (persists across deployments/restarts)

create table if not exists public.one_time_status_reports (
  id text primary key,
  status text not null default 'disarmed'
    check (status in ('disarmed', 'armed', 'in_progress', 'completed', 'failed')),
  armed_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  report_summary text,
  delivery_results jsonb not null default '[]'::jsonb,
  error_message text,
  updated_at timestamptz not null default now()
);

-- Seed in a disarmed state so deployment never triggers an SMS until explicitly armed.
insert into public.one_time_status_reports (id, status)
values ('cent_home_status_report_v1', 'disarmed')
on conflict (id) do nothing;

-- Atomic one-time claim RPC: prevents duplicate execution across retries or races.
create or replace function public.claim_one_time_status_report(
  p_report_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claimed boolean := false;
begin
  update public.one_time_status_reports
     set status = 'in_progress',
         started_at = now(),
         updated_at = now()
   where id = p_report_id
     and status = 'armed';

  get diagnostics v_claimed = row_count;
  return coalesce(v_claimed, false);
end;
$$;

alter table public.one_time_status_reports enable row level security;
revoke all on table public.one_time_status_reports from anon, authenticated;
revoke all on function public.claim_one_time_status_report(text) from public, anon, authenticated;
grant execute on function public.claim_one_time_status_report(text) to service_role;
