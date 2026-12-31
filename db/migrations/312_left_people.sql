-- 退職した人の利用を止め、本人の記憶を消す（仕様書 第11.14.1節、ADR-0237）
--
-- hr_tasks.skipped: 手続き「M2Office の利用を止める」で、担当者が「止めない」を選んだ印（再雇用・業務委託で使い続ける人）。
-- users.personal_purged_at: 止めてから 30 日で、記憶や会話を消した日時。利用を戻したら空にする。
--
-- 巻き戻し: 列を足すだけ。前の版に戻しても動く（自動で止めず、記憶も消さない。手続きの一覧に「M2Office の利用を止める」が残る）。
-- 消すなら delete from hr_tasks where code = 'stop-login'; alter table hr_tasks drop column skipped; alter table users drop column personal_purged_at;

alter table hr_tasks add column if not exists skipped boolean not null default false;
alter table users add column if not exists personal_purged_at timestamptz;

-- この仕組みが入る前に退職を記録した人で、まだ使える人。自動では止めず（期限を空にする）、担当者に選んでもらう
insert into hr_tasks (id, tenant_id, employee_id, kind, code, title, due_on)
select 'stop-login-' || e.id, e.tenant_id, e.id, 'leave', 'stop-login', 'M2Office の利用を止める', null
  from hr_employees e
  join users u on u.id = e.user_id and u.tenant_id = e.tenant_id
 where e.status = 'left' and e.category <> 'owner' and u.status = 'active'
on conflict (tenant_id, employee_id, kind, code) do nothing;
