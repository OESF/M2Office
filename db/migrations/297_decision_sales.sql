-- 意思決定支援に、営業の数字（顧客管理の見込み・まとまる割合・止まっている商談）を材料として渡す（仕様書 第60.18.9節）。
--
-- decision_sessions.sales: 営業の数字の扱い。off は使わない、asked は使うと決めてまだ集めていない、used は使った。
--   off でない相談は、顧客管理を使える人にだけ共有し、開くたびに確かめる（帳簿の数字の books と同じ形。移行 258）。
-- decision_materials.kind: 「営業の数字」（sales）を足す。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。ただし、前の版は共有の絞り込みを知らないので、戻す前に営業の数字を使った相談の共有を外す:
--   delete from decision_shares where session_id in (select id from decision_sessions where sales <> 'off');

alter table decision_sessions add column if not exists sales text not null default 'off' check (sales in ('off', 'asked', 'used'));
alter table decision_materials drop constraint if exists decision_materials_kind_check;
alter table decision_materials add constraint decision_materials_kind_check check (kind in ('attachment', 'company', 'knowledge', 'data', 'drive', 'human', 'books', 'sales')) not valid;
