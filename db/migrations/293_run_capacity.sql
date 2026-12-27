-- 業務の待ちの記録と、余力の判断の材料（仕様書 第23.8.7節「業務の待ちと余力」、第 0.834.0 版、Q-697）。
--
-- 1. runs に、待ち行列に入った時刻（queued_at）を足す。承認の後に続きから動く実行は、依頼の時刻（started_at）より
--    ずっと後に待ち行列へ戻るので、依頼の時刻では待った長さを測れない。状態が queued になるたびにデータベースが入れる。
-- 2. ワーカーが 1 分ごとに、待ちの様子を run_queue_samples に置く。全体の上限で待っているもの（waiting）と、
--    1 社の上限で待っているもの（held）を分ける。会社を持たない表で、数と秒だけを置く。7 日より古いものは消す。
-- 3. 直近 7 日の待ちとサーバーの資源をまとめて返す capacity_week() と、推移の run_queue_points()。
-- 4. マスター管理画面の「待ち行列」の最も古い待ちも、待ち行列に入った時刻で数える。止めた会社と解約した会社の分は数えない。
--
-- 巻き戻し: 前の版に戻しても動く（足した列・表・関数を前の版は使わない）。消すなら引き金 runs_queued_at と、
--           ops と public の capacity_week・run_queue_points・m2o_sample_run_queue・表 run_queue_samples を消す。

alter table runs add column if not exists queued_at timestamptz;

create or replace function m2o_runs_queued_at() returns trigger
  language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.status = 'queued' and (tg_op = 'INSERT' or old.status is distinct from 'queued') then
    new.queued_at := now();
  end if;
  return new;
end $$;
drop trigger if exists runs_queued_at on runs;
create trigger runs_queued_at before insert or update of status on runs
  for each row execute function m2o_runs_queued_at();

create table if not exists run_queue_samples (
  at          timestamptz not null default now(),
  lanes       integer not null,
  per_tenant  integer not null,
  running     integer not null,
  waiting     integer not null,
  held        integer not null,
  wait_s      integer not null,
  held_s      integer not null
);
create index if not exists run_queue_samples_at on run_queue_samples (at);
grant select, insert, delete on run_queue_samples to m2office_app;

-- いまの待ちを数えて置き、7 日より古いものを消す。すべての会社を数えるので definer で動かす（返すのは無い）
create or replace function m2o_sample_run_queue(p_lanes integer, p_per_tenant integer, p_fresh interval) returns void
  language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  insert into run_queue_samples (lanes, per_tenant, running, waiting, held, wait_s, held_s)
  with busy as (
    select b.tenant_id, count(*) as n from runs b
     where b.status = 'running' and coalesce(b.heartbeat_at, b.started_at) > now() - p_fresh
     group by b.tenant_id
  ), q as (
    select coalesce(busy.n, 0) >= p_per_tenant as held, extract(epoch from now() - coalesce(r.queued_at, r.started_at)) as s
      from runs r join tenants t on t.id = r.tenant_id left join busy on busy.tenant_id = r.tenant_id
     where r.status = 'queued' and t.status in ('trial', 'active')
  )
  select p_lanes, p_per_tenant, (select coalesce(sum(n), 0) from busy),
         count(*) filter (where not q.held), count(*) filter (where q.held),
         greatest(coalesce(max(q.s) filter (where not q.held), 0), 0)::integer, greatest(coalesce(max(q.s) filter (where q.held), 0), 0)::integer
    from q;
  delete from run_queue_samples where at < now() - interval '7 days';
end $$;
revoke all on function m2o_sample_run_queue(integer, integer, interval) from public;
grant execute on function m2o_sample_run_queue(integer, integer, interval) to m2office_app;

-- 推移。1 日は 5 分ごと、7 日は 30 分ごとに、いちばん長い待ち（秒）をまとめる
create or replace function run_queue_points(p_days integer)
  returns table (at timestamptz, wait_s integer, held_s integer, running integer, lanes integer)
  language sql stable set search_path = pg_catalog, public as $$
  select date_bin(case when p_days > 1 then interval '30 minutes' else interval '5 minutes' end, s.at, timestamptz '2000-01-01') as at,
         max(s.wait_s), max(s.held_s), max(s.running), max(s.lanes)
    from run_queue_samples s
   where s.at >= now() - make_interval(days => least(greatest(p_days, 1), 7))
   group by 1
   order by 1
$$;
revoke all on function run_queue_points(integer) from public;
grant execute on function run_queue_points(integer) to m2office_app;

-- 直近 7 日のまとめ。待ちは 1 分以上のものだけを数え、日は日本時間で区切る。
-- 混んだ日は、待ちのあった分が 10 分以上の日。Swap は、空いても減らず大きさも変わる macOS では数えない（null）
create or replace function capacity_week() returns jsonb
  language sql stable set search_path = pg_catalog, public as $$
  with q as (
    select s.*, date_trunc('minute', s.at) as m, (s.at at time zone 'Asia/Tokyo')::date as d from run_queue_samples s where s.at >= now() - interval '7 days'
  ), w as (
    select d, count(distinct m) filter (where wait_s >= 60) as wait_min, count(distinct m) filter (where held_s >= 60) as held_min,
           max(wait_s) as wait_max, max(held_s) as held_max
      from q group by d
  ), r as (
    select s.at, (s.at at time zone 'Asia/Tokyo')::date as d, s.load1 / nullif(s.cores, 0) as cpu,
           1 - s.mem_free::float8 / nullif(s.mem_total, 0) as mem,
           case when s.swap_total > 0 then 1 - s.swap_free::float8 / s.swap_total end as swap,
           1 - s.disk_free::float8 / nullif(s.disk_total, 0) as disk
      from runtime_samples s where s.at >= now() - interval '7 days'
  ), last as (select * from q order by at desc limit 1)
  select jsonb_build_object(
    'now', (select jsonb_build_object('at', l.at, 'lanes', l.lanes, 'perTenant', l.per_tenant, 'running', l.running,
              'waiting', l.waiting, 'held', l.held, 'waitS', l.wait_s, 'heldS', l.held_s) from last l),
    'queueSince', (select min(at) from q),
    'wait', (select jsonb_build_object('days', count(*) filter (where wait_min >= 10), 'minutes', coalesce(sum(wait_min), 0), 'maxS', coalesce(max(wait_max), 0)) from w),
    'held', (select jsonb_build_object('days', count(*) filter (where held_min >= 10), 'minutes', coalesce(sum(held_min), 0), 'maxS', coalesce(max(held_max), 0)) from w),
    'machineSince', (select min(at) from r),
    'memory', (select avg(mem) * 100 from r),
    'cpuHours', (select count(*) from (select 1 from r group by date_trunc('hour', at) having avg(cpu) >= 1) h),
    'swapDays', case when exists (select 1 from runtime_beats b where b.role = 'api' and b.os_name like 'macOS%') then null
                     else (select count(*) from (select 1 from r group by d having avg(swap) >= 0.1) x) end,
    'disk', (select disk * 100 from r order by at desc limit 1))
$$;
revoke all on function capacity_week() from public;
grant execute on function capacity_week() to m2office_app;

-- 運営が読む口（移行 170・179 と同じ形）
create or replace function ops.run_queue_points(p_days integer)
  returns table (at timestamptz, wait_s integer, held_s integer, running integer, lanes integer)
  language sql stable security definer set search_path = pg_catalog, public as $$
  select * from public.run_queue_points(p_days)
$$;
revoke all on function ops.run_queue_points(integer) from public;
grant execute on function ops.run_queue_points(integer) to m2office_ops;

create or replace function ops.capacity_week() returns jsonb
  language sql stable security definer set search_path = pg_catalog, public as $$
  select public.capacity_week()
$$;
revoke all on function ops.capacity_week() from public;
grant execute on function ops.capacity_week() to m2office_ops;

-- サーバー全体の稼働状況（移行 112 と同じ。待ち行列の数え方だけを変える）
create or replace function ops.server_status()
  returns jsonb
  language sql stable security definer set search_path = pg_catalog, public, ops as $$
  with b as (
    select (date_trunc('day', now() at time zone 'Asia/Tokyo')) at time zone 'Asia/Tokyo' as today,
           (date_trunc('month', now() at time zone 'Asia/Tokyo')) at time zone 'Asia/Tokyo' as month,
           now() - interval '1 hour' as h1, now() - interval '24 hours' as d1
  )
  select jsonb_build_object(
    'queue', jsonb_build_object(
      'queued', (select count(*) from runs r join tenants t on t.id = r.tenant_id where r.status = 'queued' and t.status in ('trial', 'active')),
      'oldestQueuedAt', (select min(coalesce(r.queued_at, r.started_at)) from runs r join tenants t on t.id = r.tenant_id where r.status = 'queued' and t.status in ('trial', 'active')),
      'running', (select count(*) from runs where status = 'running'),
      'awaitingApproval', (select count(*) from runs where status = 'awaiting_approval')),
    'runs', jsonb_build_object(
      'hour', (select count(*) from runs where started_at >= b.h1),
      'hourFailed', (select count(*) from runs where started_at >= b.h1 and status = 'failed'),
      'today', (select count(*) from runs where started_at >= b.today),
      'todayFailed', (select count(*) from runs where started_at >= b.today and status = 'failed')),
    'workers', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'at', w.at, 'version', w.version) order by w.at desc) from worker_beats w where w.at >= now() - interval '1 day'), '[]'::jsonb),
    'schedulesLate', (select count(*) from schedules s join tenants t on t.id = s.tenant_id
                       where s.enabled and s.next_run_at < now() - interval '5 minutes' and t.status in ('trial', 'active')),
    'targets', coalesce((select jsonb_agg(jsonb_build_object('group', g.grp, 'ok', g.ok, 'fail', g.fail, 'avgMs', g.avg_ms) order by g.grp) from (
        select split_part(target, ':', 1) as grp, sum(ok)::int as ok, sum(fail)::int as fail,
               case when sum(ok + fail) > 0 then (sum(total_ms) / sum(ok + fail))::int else null end as avg_ms
          from connection_health where minute >= b.d1 group by split_part(target, ':', 1)) g), '[]'::jsonb),
    'database', jsonb_build_object('bytes', pg_database_size(current_database()),
      'connections', (select count(*) from pg_stat_activity where datname = current_database())),
    'filesBytes', (select coalesce(sum(size), 0) from files),
    'ai', jsonb_build_object(
      'today', (select coalesce(sum(cost_jpy), 0) from ai_usage where at >= b.today),
      'month', (select coalesce(sum(cost_jpy), 0) from ai_usage where at >= b.month),
      -- 前の月の同じ時期（月の初めから、1 か月前の今まで）
      'lastMonthSamePeriod', (select coalesce(sum(cost_jpy), 0) from ai_usage where at >= b.month - interval '1 month' and at < now() - interval '1 month'))
  ) from b;
$$;
revoke all on function ops.server_status() from public;
grant execute on function ops.server_status() to m2office_ops;
