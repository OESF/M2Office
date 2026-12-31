-- 本人の受信トレイに届いたメールを、会社の問い合わせの記録に残す（仕様書 第9.5.1.1.4節 ①、ADR-0235）
--
-- inquiry_inboxes: どの宛先（inquiry@ など）を、だれが残しているか。1 つの宛先に 1 人だけ。本人が会話で頼んだときに 1 行入り、
--   やめる・問い合わせの記録を使えなくなる・Google を切断する、のどれかで消える。
-- inquiry_events.mail_user_id・inquiry_mail_messages.mail_user_id: だれの受信トレイのメールか。空なら窓口のアカウント。
--   Google を切断すると、メールとスレッドの番号だけを消し、会話の履歴の要約は残す。
-- mail_threads.inquiry_seen: 問い合わせかを見分け終えた、最後のメール。見分けられなかったときは空のままにし、次の見回りで見る。
--
-- 巻き戻し: 表と列を足すだけ。前の版に戻しても動く（本人の受信トレイの分は、窓口のメールとして見え、「メールを開く」は「見つかりません」になる）。
-- 消すなら drop table inquiry_inboxes; alter table inquiry_events drop column mail_user_id;
-- delete from inquiry_mail_messages where mail_user_id is not null; alter table inquiry_mail_messages drop column mail_user_id; alter table mail_threads drop column inquiry_seen;

create table if not exists inquiry_inboxes (
  tenant_id   text not null references tenants(id) on delete cascade,
  address     text not null,
  user_id     text not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, address)
);
create index if not exists inquiry_inboxes_user on inquiry_inboxes (tenant_id, user_id);

alter table inquiry_inboxes enable row level security;
drop policy if exists tenant_isolation on inquiry_inboxes;
create policy tenant_isolation on inquiry_inboxes
  using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on inquiry_inboxes to m2office_app;

alter table inquiry_events add column if not exists mail_user_id text;
create index if not exists inquiry_events_inbox on inquiry_events (tenant_id, mail_user_id, at) where mail_user_id is not null;

alter table inquiry_mail_messages add column if not exists mail_user_id text;
create index if not exists inquiry_mail_inbox on inquiry_mail_messages (tenant_id, mail_user_id, thread_id) where mail_user_id is not null;

alter table mail_threads add column if not exists inquiry_seen text not null default '';
