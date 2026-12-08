-- Replace the phone numbers below with E.164 formatted Indian numbers (+91...)
-- before running in Supabase SQL Editor.

insert into public.authorized_users (phone_number, label, role, is_active)
values
  ('+910000000001', 'Owner', 'admin', true),
  ('+910000000002', 'Partner', 'viewer', true)
on conflict (phone_number) do update
  set is_active = excluded.is_active,
      role = excluded.role;
