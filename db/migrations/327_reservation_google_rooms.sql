-- Google に登録した会議室とのつなぎ（仕様書 第37.19.3節、ADR-0245）。
--
-- 1. reservable_items.google_room: つないだ会議室のアドレス（1 つの会議室は、会社の中で 1 つのものにだけつなぐ）
-- 2. reservations.room_answer: 会議室の返事（受けた・待ち）。空は、まだ頼んでいないか、つないでいないもの
-- 3. reservations.meeting_event: calendar_event_id が会議の予定そのもの（取り消すときに予定を消さず、会議室だけを外す）
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない。会議の予定と一緒に取った会議室を前の版で取り消すと、会議の予定も消える）

alter table reservable_items add column if not exists google_room text;
create unique index if not exists reservable_items_google_room on reservable_items (tenant_id, google_room) where google_room is not null;

alter table reservations add column if not exists room_answer text check (room_answer in ('accepted', 'waiting'));
alter table reservations add column if not exists meeting_event boolean not null default false;
