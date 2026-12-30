-- 顧客管理の段 3 の順 2（仕様書 第60.19.4節・第60.19.7節、ADR-0230）。まとめてのメールとお知らせの効果。
--
-- crm_outreach: 配った案内 1 つ（まとめてのメールか、お知らせ）。日付・題名・宣伝か・会社で見せるか・送った人と、数えた数。
--   本文と宛先の一覧は写さない（いままでどおり、まとめてのメールの側で送った本人だけのもの）。
--   会社で見せないもの（メールを顧客管理に残すと答えていない人のまとめてのメール）は、送った人だけが読める。
-- crm_outreach_results: つながったもの 1 つ（返事・問い合わせ・商談・受注）。返事の ref_id は相手のアドレスの照合の印で、アドレスは持たない。
--   読めるのは、案内を読める人だけ（行単位の分離の条件が、案内の表の条件をそのまま使う）。
-- crm_events の種類に「案内を送った」、元に「案内」（outreach）を足す。
-- bulk_mail_recipients.thread_id: 送ったメールのスレッド。返事が、どのメールへのものかを確かめる。
--
-- 巻き戻し: 足すだけなので、前の版に戻しても動く（前の版は「案内を送った」の出来事の名前を出せない。
--   戻すなら delete from crm_events where source = 'outreach'; も行う）。
--   消すなら drop table crm_outreach_results, crm_outreach; alter table bulk_mail_recipients drop column thread_id;

create table if not exists crm_outreach (
  id              text primary key,
  tenant_id       text not null references tenants(id) on delete cascade,
  source          text not null check (source in ('bulk', 'announcement')),
  source_id       text not null,
  title           text not null default '' check (char_length(title) <= 200),
  sent_at         timestamptz not null,
  channels        text[] not null default '{}',
  advertising     boolean not null default true,
  shared          boolean not null default false,
  sender_id       text not null,
  -- 届けた数（メールを送った人の数・LINE で送った友だちの数）
  mail_sent       integer not null default 0,
  line_sent       integer,
  -- 配信を停止した人の数
  stopped         integer not null default 0,
  -- 返事を数えられているか（送った人のメールを読めなければ false。0 件とは示さない）
  replies_counted boolean not null default false,
  -- Web の記事が見られた数と、LINE が出す集計。分からなければ null
  web_views       integer,
  line_stats      jsonb,
  -- 返事をどこまで読んだか・最後に数え直した日時
  replies_until   timestamptz,
  counted_at      timestamptz,
  created_at      timestamptz not null default now(),
  unique (tenant_id, source, source_id)
);
create index if not exists crm_outreach_recent on crm_outreach (tenant_id, sent_at desc);

create table if not exists crm_outreach_results (
  tenant_id   text not null references tenants(id) on delete cascade,
  outreach_id text not null references crm_outreach(id) on delete cascade,
  kind        text not null check (kind in ('reply', 'inquiry', 'deal', 'order')),
  ref_id      text not null check (char_length(ref_id) <= 200),
  -- 結んだときのお客様（まとめた先は、読むときにたどる）。相手がお客様にいなければ null
  account_id  text references crm_accounts(id) on delete cascade,
  at          timestamptz not null,
  -- この案内から（true）・案内の後に（false）
  direct      boolean not null default false,
  basis       text not null default '' check (char_length(basis) <= 300),
  -- AI が中身を読んだか（読めていなければ、次の見回りで読む）
  judged      boolean not null default false,
  -- 数に入れるか（AI が読んで案内のことでないと分かったものを、読み直さないために残す。false は数えない）
  counted     boolean not null default true,
  primary key (tenant_id, outreach_id, kind, ref_id)
);
create index if not exists crm_outreach_results_account on crm_outreach_results (tenant_id, account_id);

alter table crm_outreach enable row level security;
drop policy if exists tenant_isolation on crm_outreach;
create policy tenant_isolation on crm_outreach
  using (tenant_id = m2o_current_tenant() and (shared or sender_id = m2o_current_user()))
  with check (tenant_id = m2o_current_tenant() and (shared or sender_id = m2o_current_user()));
grant select, insert, update, delete on crm_outreach to m2office_app;

alter table crm_outreach_results enable row level security;
drop policy if exists tenant_isolation on crm_outreach_results;
create policy tenant_isolation on crm_outreach_results
  using (tenant_id = m2o_current_tenant() and exists (select 1 from crm_outreach o where o.id = outreach_id))
  with check (tenant_id = m2o_current_tenant() and exists (select 1 from crm_outreach o where o.id = outreach_id));
grant select, insert, update, delete on crm_outreach_results to m2office_app;

alter table crm_events drop constraint if exists crm_events_source_check;
alter table crm_events add constraint crm_events_source_check
  check (source in ('cards', 'mail', 'calendar', 'reception', 'inquiries', 'sales', 'contracts', 'talk', 'followup', 'minutes', 'import', 'outreach')) not valid;

alter table bulk_mail_recipients add column if not exists thread_id text;
