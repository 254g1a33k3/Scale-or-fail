create table if not exists public.quiz_rooms (
  room_code text primary key,
  host_token text not null,
  state jsonb not null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.quiz_rooms enable row level security;

grant all on table public.quiz_rooms to service_role;
revoke all on table public.quiz_rooms from anon, authenticated;
