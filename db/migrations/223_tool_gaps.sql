-- 道具の足りなさ（仕様書 第54.4.8節、第 0.660.0 版。「磨き方」）
--
-- 拡張機能が使えなかった道具・足りなかった道具を、会社ごと・日ごと（日本時間）・種類ごと・道具の名前ごとに、回数だけ足し込む。
-- 頼みの文・引数・結果・誰の呼び出しかは持たない。運営が次に作る道具を決める材料にする。
-- 種類: not_in_catalog（作る AI が選んだが一覧に無い）・unusable（会社で使えず外した）・refused（使うときに断られた）・returns_mismatch（返すものが約束と違った）
-- 90 日を過ぎた行は、足し込むときにその会社の分を消す。
-- 運営は決めた関数（ops.tool_gaps）で、種類と道具ごとの回数と会社の数だけを、会社の名前を付けずに読む。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と関数は読まれない）。消すなら
--   drop function if exists ops.tool_gaps(); drop table tool_gaps;

create table if not exists tool_gaps (
  tenant_id  text not null references tenants(id) on delete cascade,
  day        date not null,
  kind       text not null check (kind in ('not_in_catalog', 'unusable', 'refused', 'returns_mismatch')),
  tool       text not null check (char_length(tool) between 1 and 64),
  count      integer not null default 0,
  primary key (tenant_id, day, kind, tool)
);

alter table tool_gaps enable row level security;
drop policy if exists tenant_isolation on tool_gaps;
create policy tenant_isolation on tool_gaps
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());

grant select, insert, update, delete on tool_gaps to m2office_app;

-- 運営: 直近 90 日の、種類と道具ごとの回数と、記録のあった会社の数（会社の名前と ID は返さない）
create or replace function ops.tool_gaps()
  returns table (kind text, tool text, count integer, tenants integer, last_day date)
  language sql stable security definer set search_path = pg_catalog, public as $$
  select g.kind, g.tool, sum(g.count)::integer, count(distinct g.tenant_id)::integer, max(g.day)
    from tool_gaps g
   where g.day >= (current_date - 90)
   group by g.kind, g.tool
   order by 3 desc, g.kind, g.tool;
$$;
revoke all on function ops.tool_gaps() from public;
grant execute on function ops.tool_gaps() to m2office_ops;
