-- Test data for LOCAL development only (supabase start / supabase db reset).
-- Never real people, never real phone numbers or emails. Never run against staging or production.

-- Marks this database as the local stack, so the staging tools (scripts/staging, RL-001) may run
-- against it. Staging carries its own marker; production carries none.
comment on database postgres is 'serious-ish:local';
