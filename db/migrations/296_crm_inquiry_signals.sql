-- 顧客管理の段 2 の順 2（仕様書 第60.18.5節〜第60.18.8節）。問い合わせの見立て・期限を過ぎたフォローの知らせ・結ばない関係の覚え。
--
-- inquiry_events.signal: 届いた 1 通の兆し（unhappy は不満が強い、cancel は解約や取りやめの話）。無ければ空。
-- inquiry_events.fresh: 新しい相談か注文か。空（null）は、AI が読んでいない（推論が使えなかった・前の版で届いた）。
-- crm_followups.reminded_at: 期限を 3 営業日過ぎて、本人にもう一度知らせた日時。
-- crm_followups.escalated_at: 7 営業日過ぎて、営業の責任者に知らせた日時（週に 1 回。いちばん新しい日時で数える）。
-- crm_lessons の種類に no_relation を足す: a のお客様と、b の名前の会社を、関係として結ばない（AI が違うと読んだ・人が違うと言った）。
--
-- 巻き戻し: 足すだけなので、前の版に戻しても動く（前の版は読まない）。
--   消すなら alter table inquiry_events drop column signal, drop column fresh;
--   alter table crm_followups drop column reminded_at, drop column escalated_at;
--   delete from crm_lessons where kind = 'no_relation';

alter table inquiry_events add column if not exists signal text check (signal in ('unhappy', 'cancel'));
alter table inquiry_events add column if not exists fresh boolean;
create index if not exists inquiry_events_read on inquiry_events (tenant_id, at) where fresh is not null;

alter table crm_followups add column if not exists reminded_at timestamptz;
alter table crm_followups add column if not exists escalated_at timestamptz;

alter table crm_lessons drop constraint if exists crm_lessons_kind_check;
alter table crm_lessons add constraint crm_lessons_kind_check check (kind in ('same', 'different', 'no_followup', 'no_relation'));
