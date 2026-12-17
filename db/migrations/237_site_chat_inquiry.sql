-- サイトのチャットの会話を問い合わせとして残す（仕様書 第51.13.1節、第 0.706.0 版。Q-501・Q-502、ADR-0169）
--
-- inquiries・inquiry_events: 経路に「チャット」（chat）を足す。
-- site_chat_conversations.inquiry_id: その会話から作った問い合わせ（同じ会話は 1 件の問い合わせにしかしない）。
--   問い合わせを消したら、つながりだけを外す（会話は残す）。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。経路が chat の問い合わせがあると、前の版の画面は経路の名前を出せない。
--   戻すなら delete from inquiry_events where channel = 'chat'; delete from inquiries where channel = 'chat'; のあと、
--   経路の決まりを元の 6 つに戻し、alter table site_chat_conversations drop column inquiry_id;

alter table inquiries drop constraint if exists inquiries_channel_check;
alter table inquiries add constraint inquiries_channel_check
  check (channel in ('phone', 'mail', 'form', 'line', 'visit', 'chat', 'other'));

alter table inquiry_events drop constraint if exists inquiry_events_channel_check;
alter table inquiry_events add constraint inquiry_events_channel_check
  check (channel in ('phone', 'mail', 'form', 'line', 'visit', 'chat', 'other'));

alter table site_chat_conversations add column if not exists inquiry_id text references inquiries(id) on delete set null;
create index if not exists site_chat_conversations_inquiry on site_chat_conversations (tenant_id, inquiry_id) where inquiry_id is not null;
