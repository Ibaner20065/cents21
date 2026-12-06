-- CEnT@HOME Availability Monitor - Initial Seed
-- Replace the phone numbers below with E.164 formatted numbers (+countrycode...)
-- No fixed target date is required.
-- The monitoring engine will automatically discover all upcoming CEnT@HOME dates.

insert into public.authorized_users (phone_number, label, is_active)
values
  ('+918637870751', 'Owner', true),
  ('+916289638772', 'Partner', true)
on conflict (phone_number) do update
  set is_active = excluded.is_active;

-- No monitored_dates entry is inserted here.
-- All upcoming CEnT@HOME dates will be discovered automatically
-- from the official CISIA calendar during monitoring.