-- 意思決定支援の討論で、視点の役が見落としを指摘できるようにする（仕様書 第43.20.8節）。
--
-- decision_sessions.lenses: 討論ごとに選んだ視点（だれの視点か・わけ・話し終えたか）。ワーカーが途中で止まっても、続きから話せるように持つ。
-- decision_turns・decision_claims: 話し手に視点の役（lens）、発言の段に lens、主張の種類に補い（add）を足す。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。視点の役の発言がある相談は、前の版の画面では話し手の名前が出ない。

alter table decision_sessions add column if not exists lenses jsonb not null default '[]';

alter table decision_turns drop constraint if exists decision_turns_role_check;
alter table decision_turns add constraint decision_turns_role_check check (role in ('con', 'pro', 'lens', 'judge', 'human'));
alter table decision_turns drop constraint if exists decision_turns_stage_check;
alter table decision_turns add constraint decision_turns_stage_check check (stage in ('main', 'lens', 'dig', 'summary', 'compare', 'report'));

alter table decision_claims drop constraint if exists decision_claims_role_check;
alter table decision_claims add constraint decision_claims_role_check check (role in ('con', 'pro', 'lens', 'human'));
alter table decision_claims drop constraint if exists decision_claims_kind_check;
alter table decision_claims add constraint decision_claims_kind_check check (kind in ('new', 'rebut', 'counter', 'support', 'concede', 'revise', 'add'));
