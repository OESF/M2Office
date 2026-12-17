-- サイトのチャットの QA の案を履歴から作る（仕様書 第51.13.1節、第 0.707.0 版。Q-499・Q-500、ADR-0169）
--
-- site_chat_qa.asked: 履歴から作った案なら、その話題が聞かれた数（プログラムが数えたもの）。ほかは null。
-- site_chat_dismissed: 管理者が消した AI の案の話題（質問の文）。同じ話題を 90 日は案にしない。90 日を過ぎたら消す。
--
-- 巻き戻し: 前の版に戻しても動く（足した列と表は読まれない）。
--   消すなら drop table site_chat_dismissed; alter table site_chat_qa drop column asked;

alter table site_chat_qa add column if not exists asked integer;

create table if not exists site_chat_dismissed (
  tenant_id     text not null references tenants(id) on delete cascade,
  topic         text not null,
  dismissed_at  timestamptz not null default now(),
  primary key (tenant_id, topic)
);

alter table site_chat_dismissed enable row level security;
drop policy if exists tenant_isolation on site_chat_dismissed;
create policy tenant_isolation on site_chat_dismissed
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on site_chat_dismissed to m2office_app;
