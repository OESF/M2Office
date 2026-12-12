-- Google Workspace の API を呼んだ回数（仕様書 第14.3.5.5節、Q-448）
--
-- 会社ごと・製品ごと（gmail・calendar・drive など）・日ごと（日本時間）に、HTTP の要求の回数だけを足し込む。
-- 中身と誰の呼び出しかは持たない。Google の量の上限（1 日・1 プロジェクト・1 製品あたり）に収まるかを、
-- 推測でなく実際の数で見るため（Q-444）。400 日を過ぎた行は消す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table google_api_usage;

create table if not exists google_api_usage (
  tenant_id  text not null references tenants(id) on delete cascade,
  day        date not null,
  product    text not null,
  calls      bigint not null default 0,
  primary key (tenant_id, day, product)
);

alter table google_api_usage enable row level security;
drop policy if exists tenant_isolation on google_api_usage;
create policy tenant_isolation on google_api_usage
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());

grant select, insert, update, delete on google_api_usage to m2office_app;
