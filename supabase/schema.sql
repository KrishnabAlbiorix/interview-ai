-- Drop existing tables to recreate with updated constraints
drop table if exists public.transcripts cascade;
drop table if exists public.interviews cascade;

-- ==========================================
-- Table: interviews
-- Tracks the active and completed interview sessions, candidate details, and final evaluations.
-- ==========================================
create table public.interviews (
    id uuid primary key default uuid_generate_v4(),
    job_title text default 'Software Engineer',
    candidate_name text,
    candidate_email text,
    status text not null default 'pending' check (status in ('pending', 'active', 'completed', 'cancelled')),
    recording_url text,
    evaluation_data jsonb,
    started_at timestamp with time zone default timezone('utc'::text, now()) not null,
    ended_at timestamp with time zone
);

-- ==========================================
-- Table: transcripts
-- Stores the conversation history for each interview.
-- ==========================================
create table public.transcripts (
    id uuid primary key default uuid_generate_v4(),
    interview_id uuid references public.interviews(id) on delete cascade not null,
    role text not null check (role in ('ai', 'candidate', 'system')),
    content text not null,
    created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- ==========================================
-- Security: Row Level Security (RLS) Policies
-- ==========================================
alter table public.interviews enable row level security;
alter table public.transcripts enable row level security;

-- Policies for 'interviews'
create policy "Allow anonymous inserts on interviews"
    on public.interviews for insert
    to anon
    with check (true);

create policy "Allow anonymous reads on interviews"
    on public.interviews for select
    to anon
    using (true);

create policy "Allow anonymous updates on interviews"
    on public.interviews for update
    to anon
    using (true);

-- Policies for 'transcripts'
create policy "Allow anonymous inserts on transcripts"
    on public.transcripts for insert
    to anon
    with check (true);

create policy "Allow anonymous reads on transcripts"
    on public.transcripts for select
    to anon
    using (true);