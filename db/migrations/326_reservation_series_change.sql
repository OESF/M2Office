-- 繰り返しの予約を、これからの回だけまとめて変える（仕様書 第37.19.2節、ADR-0245）。
--
-- 1. reservations.series_day: 繰り返しの決まりの上で、どの日の回か。1 回だけ別の日へ動かしても変わらない
-- 2. reservations.by_hand: その回だけを人が変えた・取り消した。まとめて変えるときに動かさず、作り直さない
--
-- 前からある回は、いまの日を決まりの上の日とみなし、決まりと違う回と、続いている繰り返しの取り消した回に印を付ける
-- （決まりを変えて取り消したものは、この版より前には無い）。
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）

alter table reservations add column if not exists series_day date;
alter table reservations add column if not exists by_hand boolean not null default false;

update reservations r
   set series_day = (r.start_at at time zone 'Asia/Tokyo')::date,
       by_hand = case
         when r.status = 'cancelled' then s.status = 'active'
         else r.item_id <> s.item_id
           or r.purpose <> s.purpose
           or to_char(r.start_at at time zone 'Asia/Tokyo', 'HH24:MI') <> s.start_time
           or to_char(r.end_at at time zone 'Asia/Tokyo', 'HH24:MI') <> (case when s.end_time = '24:00' then '00:00' else s.end_time end)
           or extract(dow from r.start_at at time zone 'Asia/Tokyo')::int <> s.weekday
       end
  from reservation_series s
 where r.series_id = s.id and r.tenant_id = s.tenant_id and r.series_day is null;
