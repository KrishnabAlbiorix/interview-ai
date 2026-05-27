-- ==========================================
-- PHASE 2 SCHEMA: Authentication & Ownership
-- ==========================================

-- 1. Drop existing/legacy tables
drop table if exists public.coding_submissions cascade;
drop table if exists public.interview_evaluations cascade;
drop table if exists public.interview_messages cascade;
drop table if exists public.transcripts cascade;
drop table if exists public.interviews cascade;

-- 2. Create Tables

-- Table: interviews
create table public.interviews (
    id uuid primary key default uuid_generate_v4(),
    created_by uuid references auth.users(id) not null,
    candidate_name text,
    candidate_email text,
    position text default 'Software Engineer',
    interview_type text default 'Technical',
    difficulty text default 'Medium',
    duration integer default 15,
    status text not null default 'pending' check (status in ('pending', 'active', 'completed', 'cancelled', 'incomplete', 'partially_completed')),
    invite_token uuid default uuid_generate_v4(),
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Table: interview_messages (Replaces transcripts)
create table public.interview_messages (
    id uuid primary key default uuid_generate_v4(),
    interview_id uuid references public.interviews(id) on delete cascade not null,
    speaker text not null check (speaker in ('ai', 'candidate', 'system')),
    raw_transcript text,
    cleaned_transcript text not null,
    audio_url text,
    timestamp timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Table: interview_evaluations (Separated from JSONB column)
create table public.interview_evaluations (
    id uuid primary key default uuid_generate_v4(),
    interview_id uuid references public.interviews(id) on delete cascade not null unique,
    overall_score numeric,
    communication_score numeric,
    technical_score numeric,
    coding_score numeric,
    confidence_score numeric,
    strengths jsonb,
    weaknesses jsonb,
    summary text,
    created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Table: coding_submissions
create table public.coding_submissions (
    id uuid primary key default uuid_generate_v4(),
    interview_id uuid references public.interviews(id) on delete cascade not null,
    language text not null,
    code text not null,
    output text,
    passed boolean,
    score numeric,
    created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- 3. Row Level Security (RLS)
alter table public.interviews enable row level security;
alter table public.interview_messages enable row level security;
alter table public.interview_evaluations enable row level security;
alter table public.coding_submissions enable row level security;

-- Recruiter Policies: Authenticated users can fully manage ONLY their own data
create policy "Recruiters manage own interviews" 
    on public.interviews for all to authenticated using (auth.uid() = created_by);

create policy "Recruiters manage own messages" 
    on public.interview_messages for all to authenticated 
    using (interview_id in (select id from public.interviews where created_by = auth.uid()));

create policy "Recruiters manage own evaluations" 
    on public.interview_evaluations for all to authenticated 
    using (interview_id in (select id from public.interviews where created_by = auth.uid()));

create policy "Recruiters manage own coding submissions" 
    on public.coding_submissions for all to authenticated 
    using (interview_id in (select id from public.interviews where created_by = auth.uid()));

-- Candidate/Backend Policies: Allowed for anonymous access to facilitate the interview flow.
create policy "Allow anonymous read of interviews" on public.interviews for select to anon using (true);
create policy "Allow anonymous update of interviews" on public.interviews for update to anon using (true);

create policy "Allow anonymous read of messages" on public.interview_messages for select to anon using (true);
create policy "Allow anonymous insert of messages" on public.interview_messages for insert to anon with check (true);

create policy "Allow anonymous insert of evaluations" on public.interview_evaluations for insert to anon with check (true);

create policy "Allow anonymous insert of coding submissions" on public.coding_submissions for insert to anon with check (true);

-- 4. Storage Setup
insert into storage.buckets (id, name, public) 
values ('recordings', 'recordings', true) 
on conflict (id) do nothing;

drop policy if exists "Allow public access to recordings" on storage.objects;
create policy "Allow public access to recordings" 
on storage.objects for select to anon 
using ( bucket_id = 'recordings' );

drop policy if exists "Allow anonymous uploads to recordings" on storage.objects;
create policy "Allow anonymous uploads to recordings" 
on storage.objects for insert to anon 
with check ( bucket_id = 'recordings' );