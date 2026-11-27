-- In-progress workouts are auto-saved as status 'unfinished' so nothing is
-- lost if the user never taps Log Workout; Log (or "Log it") flips them to
-- 'finished'. Existing rows (and clients that don't send status) are finished.
-- started_at keeps the session timer (ms epoch) across a resume.
alter table workout_logs add column if not exists status text not null default 'finished';
alter table workout_logs drop constraint if exists workout_logs_status_check;
alter table workout_logs add constraint workout_logs_status_check check (status in ('unfinished', 'finished'));
alter table workout_logs add column if not exists started_at bigint;
