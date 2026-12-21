-- 法人税の申告（仕様書 第58.19.3節、ADR-0183）。申告の答えの表（bk_returns）に、法人税の申告書の種類を足す。
--
-- 巻き戻し: 前の版に戻しても動く（法人税の行は読まれない）。
--   制約を戻すなら、先に法人税の行を持ち出して消す（**申告の記録なので、消す前に必ず残す**）。

alter table bk_returns drop constraint if exists bk_returns_kind_check;
-- 移行 263 で 'sole' を足して付け直す。毎回すべて流すので、ここでは今ある行を確かめない
alter table bk_returns add constraint bk_returns_kind_check check (kind in ('consumption', 'corporate')) not valid;
