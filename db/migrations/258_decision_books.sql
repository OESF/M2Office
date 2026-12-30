-- 意思決定支援に、帳簿の数字を材料として渡す（仕様書 第58.25節）。
--
-- decision_sessions.books: 帳簿の数字の扱い。off は使わない、asked は使うと決めてまだ集めていない、used は使った。
--   off でない相談は、帳簿を見られる人にだけ共有し、開くたびに確かめる。
-- decision_claims.unverified: 会社の数字を根拠に挙げているのに、材料に無い数字がある主張の印。
-- decision_materials.kind: 「会社の数字」（books）を足す。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。ただし、前の版は共有の絞り込みを知らないので、戻す前に帳簿の数字を使った相談の共有を外す:
--   delete from decision_shares where session_id in (select id from decision_sessions where books <> 'off');

alter table decision_sessions add column if not exists books text not null default 'off' check (books in ('off', 'asked', 'used'));
alter table decision_claims add column if not exists unverified boolean not null default false;
alter table decision_materials drop constraint if exists decision_materials_kind_check;
alter table decision_materials add constraint decision_materials_kind_check check (kind in ('attachment', 'company', 'knowledge', 'data', 'drive', 'human', 'books')) not valid;  -- 移行は毎回すべて流すため、後で足した種類（営業の数字）の行があっても止まらないよう、ここでは確かめない（最後の形は移行 297）
