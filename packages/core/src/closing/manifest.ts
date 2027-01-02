/**
 * @file 会社のデータの持ち出しに入れるものの一覧。データベースの表ごとに、だれの書き出しに、どの名前で入れるかを決める。
 *
 * 表を足したら、ここに 1 行足す（入れないなら {@link NOT_EXPORTED} にわけを書く）。どちらにも無い表があると、テストが落ちる。
 *
 * だれに渡すかは、ふだん画面で見られる範囲にそろえる。管理者でも、ほかの人の会話・記憶・依頼と、
 * 人事区画・帳簿の中身は受け取れない（仕様書 第6.2.3節・第16.3.6節・第58.13節）。
 *
 * @see 仕様書 第23.3.3節
 */

/** 書き出しの部分。`mine` はだれでも（自分のものだけ）、`company` は管理者、`hr` は人事区画、`books` は経理の担当、`expenses` は経費の担当。 */
export type ExportPart = 'mine' | 'company' | 'hr' | 'books' | 'expenses';

/** 部分の、ZIP の中のフォルダーの名前。 */
export const EXPORT_PART_LABELS: Record<ExportPart, string> = {
  mine: '自分のデータ', company: '会社のデータ', hr: '人事・給与', books: '会計', expenses: '経費',
};

/** 1 つの表の書き出し。 */
export interface ExportSheet {
  table: string;
  part: ExportPart;
  /** 日本語の名前（CSV のファイルの名前）。 */
  label: string;
  /** 行を絞る条件。`t` がその表、`$2` が本人、`$3` が本人の入っている権限区画、`$4` が全員で使うクルーの表（`拡張機能:表`）。 */
  where?: string;
  /** 行を 1 つに決める列（既定は `id`）。文書や中身を持つ表だけが使う。 */
  pk?: string;
  /** 1 行を 1 つの文書（Markdown）としても入れる列。 */
  doc?: { title: string; body: string };
  /** ファイルの置き場にある中身を指す列（`files.id`）。 */
  fileIds?: string[];
  /** 列（既定は `id`）の値から決まる名前で、ファイルの置き場にある中身。`name` は元のファイルの名前の列。 */
  stored?: { key: (value: string) => string; from?: string; name?: string }[];
  /** 表の中に入っている中身（画像・音声）の列。 */
  bytes?: string;
}

const MY_JOB = 'exists (select 1 from runs r join jobs j on j.id = r.job_id where r.id = t.run_id and r.tenant_id = $1 and j.requested_by = $2)';
const MY_SESSION = 'exists (select 1 from decision_sessions s where s.id = t.session_id and s.tenant_id = $1 and s.created_by = $2)';
const MY_CHECK = 'exists (select 1 from decision_checks c join decision_sessions s on s.id = c.session_id where c.id = t.check_id and s.tenant_id = $1 and s.created_by = $2)';
const MY_EMPLOYEE = 't.employee_id in (select e.id from hr_employees e where e.tenant_id = $1 and e.user_id = $2)';
const OPEN_KNOWLEDGE = '(t.compartment is null or t.compartment = any($3))';
const OPEN_PROJECT = "exists (select 1 from projects p where p.id = t.project_id and p.tenant_id = $1 and p.visibility = 'company')";
/** 参加している人だけに見せるプロジェクトのうち、本人が担当か参加者のもの。 */
const MEMBER_OF = (id: string) => `exists (select 1 from projects p where p.id = ${id} and p.tenant_id = $1 and p.visibility = 'members'
  and (p.owner_id = $2 or exists (select 1 from project_members pm where pm.project_id = p.id and pm.tenant_id = $1 and pm.user_id = $2)))`;
/** 本人が見られるお客様（会社で共有か、主な担当か、見せる人に入っている。仕様書 第60.18.2節）。`limited` なら、見せる人を決めたものだけ。 */
const SEEN_CUSTOMER = (id: string, limited = false) => `exists (select 1 from crm_accounts a where a.id = ${id} and a.tenant_id = $1 and ${limited ? 'a.audience is not null' : 'true'}
  and (a.audience is null or a.owner_id = $2 or a.audience->'users' ? $2
    or exists (select 1 from user_group_members m where m.tenant_id = $1 and m.user_id = $2 and a.audience->'groups' ? m.group_id)))`;
const SEEN_DEAL = "exists (select 1 from crm_deals d where d.id = t.deal_id and d.tenant_id = $1 and " + SEEN_CUSTOMER('d.account_id') + ')';
const MY_EXPENSE = "exists (select 1 from exp_items i where i.id = t.item_id and i.tenant_id = $1 and i.person_kind = 'user' and i.person_id = $2)";

/** 本人だけに見える案内の効果（メールを顧客管理に残すと答えていない人の、まとめてのメール。仕様書 第60.19.4節）。 */
const MY_OUTREACH = (t: string) => `(${t}.sender_id = $2 and not ${t}.shared)`;

const own = (table: string, label: string, column = 'user_id', more: Partial<ExportSheet> = {}): ExportSheet =>
  ({ table, part: 'mine', label, where: `t.${column} = $2`, ...more });
const company = (table: string, label: string, more: Partial<ExportSheet> = {}): ExportSheet => ({ table, part: 'company', label, ...more });
const hr = (table: string, label: string, more: Partial<ExportSheet> = {}): ExportSheet => ({ table, part: 'hr', label, ...more });
const books = (table: string, label: string, more: Partial<ExportSheet> = {}): ExportSheet => ({ table, part: 'books', label, ...more });
const expenses = (table: string, label: string, more: Partial<ExportSheet> = {}): ExportSheet => ({ table, part: 'expenses', label, ...more });

/** 持ち出しに入れる表。並びが、フォルダーの中の番号の順になる。 */
export const EXPORT_SHEETS: readonly ExportSheet[] = [
  // ---- 自分のデータ ----
  own('conversations', '秘書との会話'),
  own('conversation_digests', '会話の要約'),
  own('memories', '秘書が覚えたこと'),
  own('user_profiles', '秘書が書いた本人の紹介'),
  own('secretary_memos', 'メモ'),
  own('case_notes', '進行中の件'),
  own('briefs', 'ブリーフ', 'user_id', { pk: 'run_id', doc: { title: 'title', body: 'body' } }),
  own('jobs', '業務の依頼', 'requested_by'),
  own('runs', '業務の実行', 'job_id', { where: 'exists (select 1 from jobs j where j.id = t.job_id and j.tenant_id = $1 and j.requested_by = $2)' }),
  own('artifacts', '業務の結果', 'run_id', { where: MY_JOB, doc: { title: 'title', body: 'body' } }),
  { table: 'approvals', part: 'mine', label: '自分が判断した承認', where: '(t.approver_user_id = $2 or t.decided_by = $2)' },
  own('plans', '秘書の段取り'),
  { table: 'plan_steps', part: 'mine', label: '秘書の段取りの中身', where: 'exists (select 1 from plans p where p.id = t.plan_id and p.tenant_id = $1 and p.user_id = $2)' },
  own('schedules', '定時実行'),
  own('files', 'ファイル', 'owner_user_id', { fileIds: ['id'] }),
  own('library_items', 'ナレッジの文書', 'owner_id'),
  { table: 'contacts', part: 'mine', label: '自分だけの名刺', where: "(t.scope = 'personal' and t.owner_user_id = $2)" },
  { table: 'contact_cards', part: 'mine', label: '自分だけの名刺の画像', where: "(t.scope = 'personal' and t.owner_user_id = $2)", fileIds: ['front_file_id', 'back_file_id'] },
  { table: 'contact_changes', part: 'mine', label: '自分だけの名刺の変更', where: "(t.scope = 'personal' and t.owner_user_id = $2)" },
  own('bulk_mails', '一括のメール', 'owner_user_id'),
  own('bulk_mail_recipients', '一括のメールの宛先', 'owner_user_id'),
  own('mail_threads', 'メールの一覧の要約'),
  own('mail_categories', 'メールのカテゴリー'),
  own('mail_lessons', 'メールの分け方で覚えたこと'),
  own('schedule_requests', '日程の調整', 'requested_by'),
  own('slide_decks', 'スライドと文書'),
  own('slide_themes', 'スライドの見本', 'user_id', { bytes: 'thumbnail' }),
  own('report_exports', '報告の書き出し'),
  own('decision_sessions', '意思決定支援の相談', 'created_by'),
  own('decision_turns', '意思決定支援の討論', 'id', { where: MY_SESSION }),
  own('decision_materials', '意思決定支援の材料', 'session_id', { where: MY_SESSION }),
  own('decision_claims', '意思決定支援の論点', 'session_id', { where: MY_SESSION }),
  own('decision_outcomes', '意思決定支援の決めたこと', 'session_id', { where: MY_SESSION }),
  own('decision_checks', '意思決定支援の確かめること', 'session_id', { where: MY_SESSION }),
  own('decision_check_values', '意思決定支援の確かめた値', 'check_id', { where: MY_CHECK }),
  own('decision_lookbacks', '意思決定支援の振り返り', 'session_id', { where: MY_SESSION }),
  own('bk_income_returns', '所得税の確定申告の答え', 'owner_user_id'),
  own('bk_owner_outlooks', '税と保険料の見込みへの答え', 'owner_user_id'),
  { table: 'exp_items', part: 'mine', label: '自分の経費', where: "(t.person_kind = 'user' and t.person_id = $2)" },
  { table: 'exp_receipts', part: 'mine', label: '自分の経費の領収書', where: MY_EXPENSE, stored: [{ key: (id) => `expense-receipt-${id}` }] },
  own('exp_passes', '自分の通勤の定期', 'person_id', { where: "(t.person_kind = 'user' and t.person_id = $2)" }),
  own('hr_employees', '自分の従業員の台帳'),
  { table: 'att_punches', part: 'mine', label: '自分の打刻', where: MY_EMPLOYEE },
  { table: 'leave_grants', part: 'mine', label: '自分の有給の付与', where: MY_EMPLOYEE },
  { table: 'leave_takes', part: 'mine', label: '自分の休み', where: MY_EMPLOYEE },
  { table: 'hr_shift_requests', part: 'mine', label: '自分のシフトの希望', where: MY_EMPLOYEE },
  { table: 'pay_slips', part: 'mine', label: '自分の給与の明細', where: `${MY_EMPLOYEE} and exists (select 1 from pay_runs r where r.id = t.run_id and r.tenant_id = $1 and r.status in ('confirmed', 'paid') and r.kind <> 'trial')` },
  { table: 'yea_declarations', part: 'mine', label: '自分の年末調整の申告', where: MY_EMPLOYEE },
  { table: 'projects', part: 'mine', label: '参加者だけのプロジェクト', where: MEMBER_OF('t.id') },
  { table: 'project_tasks', part: 'mine', label: '参加者だけのプロジェクトの作業', where: MEMBER_OF('t.project_id') },
  { table: 'project_events', part: 'mine', label: '参加者だけのプロジェクトの記録', where: MEMBER_OF('t.project_id') },
  { table: 'project_task_refs', part: 'mine', label: '参加者だけのプロジェクトの資料', where: MEMBER_OF('t.project_id') },
  { table: 'crm_accounts', part: 'mine', label: '見せる人を決めたお客様', where: SEEN_CUSTOMER('t.id', true) },
  { table: 'crm_deals', part: 'mine', label: '見せる人を決めたお客様の商談', where: SEEN_CUSTOMER('t.account_id', true) },
  { table: 'crm_events', part: 'mine', label: '見せる人を決めたお客様との出来事', where: SEEN_CUSTOMER('t.account_id', true) },
  { table: 'crm_followups', part: 'mine', label: '見せる人を決めたお客様へのフォロー', where: SEEN_CUSTOMER('t.account_id', true) },
  { table: 'crm_surveys', part: 'mine', label: '見せる人を決めたお客様の満足度', where: SEEN_CUSTOMER('t.account_id', true) },
  own('crm_outreach', '自分だけに見える案内の効果', 'sender_id', { where: MY_OUTREACH('t') }),
  { table: 'crm_outreach_results', part: 'mine', label: '自分だけに見える案内とつながったもの', pk: 'ref_id', where: `exists (select 1 from crm_outreach o where o.id = t.outreach_id and ${MY_OUTREACH('o')})` },
  own('extension_records', '自分が作ったクルーの記録', 'created_by'),
  own('user_settings', '個人設定'),
  own('user_uploaded_photos', '自分のアバター', 'user_id', { pk: 'user_id', bytes: 'bytes' }),

  // ---- 会社のデータ ----
  company('users', '利用者'),
  company('user_groups', 'グループ'),
  company('user_group_members', 'グループの参加者'),
  company('compartments', '権限区画'),
  company('compartment_groups', '権限区画のグループ'),
  company('tenant_settings', '会社の設定'),
  company('company_designs', '会社の見た目'),
  company('knowledge_items', '会社の知識', { where: OPEN_KNOWLEDGE, doc: { title: 'title', body: 'body' } }),
  company('knowledge_item_versions', '会社の知識の前の版', { where: OPEN_KNOWLEDGE }),
  company('knowledge_gaps', '答えられなかった質問'),
  company('promotions', '会社の知識への昇格'),
  company('company_rule_drafts', '会社の決まりの下書き'),
  company('company_rule_notices', '会社の決まりの知らせ'),
  company('company_rule_reads', '会社の決まりを読んだ人'),
  company('contacts', '名刺', { where: "t.scope = 'company'" }),
  company('contact_cards', '名刺の画像', { where: "t.scope = 'company'", fileIds: ['front_file_id', 'back_file_id'] }),
  company('contact_changes', '名刺の変更', { where: "t.scope = 'company'" }),
  company('counterparts', '取引先の見立て'),
  company('crm_accounts', 'お客様', { where: SEEN_CUSTOMER('t.id') }),
  company('crm_stages', '商談の段'),
  company('crm_deals', '商談', { where: SEEN_CUSTOMER('t.account_id') }),
  company('crm_deal_steps', '商談の段階の動き', { where: SEEN_DEAL }),
  company('crm_events', 'お客様との出来事', { where: SEEN_CUSTOMER('t.account_id') }),
  company('crm_followups', 'お客様へのフォロー', { where: SEEN_CUSTOMER('t.account_id') }),
  company('crm_links', 'お客様との結び付き', { where: SEEN_CUSTOMER('t.account_id') }),
  company('crm_relations', 'お客様どうしの関係', { where: `${SEEN_CUSTOMER('t.account_id')} and (t.other_account_id is null or ${SEEN_CUSTOMER('t.other_account_id')})` }),
  company('crm_months', '営業の月ごとの控え', { pk: 'month' }),
  company('crm_outreach', '案内の効果', { where: 't.shared' }),
  company('crm_outreach_results', '案内とつながったもの', { pk: 'ref_id', where: `exists (select 1 from crm_outreach o where o.id = t.outreach_id and o.shared) and (t.account_id is null or (${SEEN_CUSTOMER('t.account_id')}
    and not exists (select 1 from crm_accounts m where m.id = t.account_id and m.tenant_id = $1 and m.merged_into is not null and not ${SEEN_CUSTOMER('m.merged_into')})))` }),
  company('crm_survey_batches', '満足度を聞いた、承認のまとまり'),
  company('crm_surveys', 'お客様の満足度', { where: SEEN_CUSTOMER('t.account_id') }),
  company('crm_lessons', 'お客様の見分け方で覚えたこと', { where: `not exists (select 1 from crm_accounts x where x.tenant_id = $1 and x.id in (t.a, t.b) and not ${SEEN_CUSTOMER('x.id')})` }),
  company('inquiries', '問い合わせ'),
  company('inquiry_events', '問い合わせのやり取り'),
  company('inquiry_tasks', '問い合わせの対応'),
  company('inquiry_replies', '問い合わせへの返事'),
  company('inquiry_reviews', '問い合わせの月のまとめ'),
  company('inquiry_line_users', '問い合わせの LINE の相手'),
  company('contracts', '契約'),
  company('quotes', '見積書', { fileIds: ['file_id'] }),
  company('sales_orders', '受注', { fileIds: ['source_file_id'] }),
  company('sales_documents', '販売の書類', { fileIds: ['file_id'] }),
  company('sales_parties', '販売の相手'),
  company('inventory_items', '在庫の商品', { stored: [{ from: 'photo_file_id', key: (id) => `inventory-image-${id}` }] }),
  company('inventory_codes', '在庫のコード'),
  company('inventory_suppliers', '在庫の仕入先'),
  company('inventory_locations', '在庫の置き場'),
  company('inventory_lots', '在庫のロット'),
  company('inventory_stock', '在庫の数'),
  company('inventory_moves', '在庫の入出庫'),
  company('inventory_transfer_skips', '移動の案を出さない倉庫の組'),
  company('inventory_events', '会社の行事（在庫の見込み）'),
  company('inventory_event_items', '会社の行事と品目の倍率'),
  company('inventory_counts', '棚卸'),
  company('inventory_count_lines', '棚卸の明細'),
  company('inventory_orders', '発注', { fileIds: ['file_id'] }),
  company('inventory_order_lines', '発注の明細'),
  company('inventory_order_receipts', '発注の入荷'),
  company('inventory_reservations', '在庫の取り置き'),
  company('inventory_bookings', '在庫につなぐ予約'),
  company('inventory_booking_sources', '在庫につなぐ予約の元'),
  company('inventory_menu_items', 'メニューと使う商品'),
  company('inventory_sales', '在庫のアプリでの販売'),
  company('inventory_sale_unmatched', '商品が分からなかった販売'),
  company('inventory_market_checks', '市場の価格の調べ'),
  company('inventory_publications', '在庫の公開'),
  company('projects', 'プロジェクト', { where: "t.visibility = 'company'" }),
  company('project_members', 'プロジェクトの参加者', { where: OPEN_PROJECT }),
  company('project_partners', 'プロジェクトの協力者', { where: OPEN_PROJECT }),
  company('project_tasks', 'プロジェクトの作業', { where: OPEN_PROJECT }),
  company('project_links', 'プロジェクトの作業の順番', { where: OPEN_PROJECT }),
  company('project_task_refs', 'プロジェクトの資料', { where: OPEN_PROJECT }),
  company('project_events', 'プロジェクトの記録', { where: OPEN_PROJECT }),
  company('members', '会員'),
  company('member_points', '会員のポイント'),
  company('member_rewards', '会員の特典'),
  company('member_messages', '会員へのお知らせ'),
  company('reservable_items', '予約できるもの'),
  company('reservations', '予約'),
  company('reservation_series', '繰り返しの予約'),
  company('reception_visits', '来訪の予定'),
  company('reception_checkins', '受付の記録'),
  company('announcements', 'お知らせの作成'),
  company('announcement_outputs', 'お知らせの出し先'),
  company('business_closures', '休業日'),
  company('web_columns', 'コラム'),
  company('web_column_versions', 'コラムの本文'),
  company('web_column_photos', 'コラムの写真', { fileIds: ['file_id'] }),
  company('web_column_themes', 'コラムの題材'),
  company('site_edits', 'サイトの更新'),
  company('site_chat_settings', 'サイトのチャットの設定'),
  company('site_chat_qa', 'サイトのチャットの問答'),
  company('site_chat_conversations', 'サイトのチャットの会話'),
  company('site_chat_turns', 'サイトのチャットのやり取り'),
  company('web_page_metrics', 'サイトのページの数字'),
  company('web_review_reports', 'Webの分析'),
  company('web_review_findings', 'Webの分析の気づき'),
  company('competitor_profiles', '競合を見るときの自社の情報'),
  company('competitors', '競合'),
  company('competitor_facts', '競合の事実'),
  company('competitor_reports', '競合の報告'),
  company('subsidy_candidates', '補助金の候補'),
  company('print_designs', '販促物'),
  company('print_design_versions', '販促物の版', { stored: ['canva', 'canvapng', 'image', 'preview'].map((k) => ({ key: (id: string) => `print-${id}-${k}` })) }),
  company('media_works', '画像と動画'),
  company('media_versions', '画像と動画の版', { stored: ['landscape', 'portrait'].flatMap((side) => ['', '-s'].map((small) => ({ key: (id: string) => `media-${id}-${side}${small}` }))) }),
  company('media_parts', '画像と動画の部品', { stored: [{ key: (id) => `media-part-${id}` }] }),
  company('signage_screens', 'サイネージの画面'),
  company('signage_asset_sets', 'サイネージの PDF とスライド'),
  company('signage_assets', 'サイネージの素材', { stored: [{ key: (id) => `signage-${id}`, name: 'name' }] }),
  company('signage_entries', 'サイネージの流れ'),
  company('signage_bands', 'サイネージの時間帯'),
  company('signage_sounds', 'サイネージの音', { bytes: 'bytes' }),
  company('column_bgm', 'コラムの動画の曲', { bytes: 'bytes' }),
  company('notices', '社内のお知らせ'),
  company('notice_receipts', '社内のお知らせを見た人'),
  company('extension_records', 'クルーの記録', { where: "(t.extension_id || ':' || t.table_key) = any($4)" }),
  company('tenant_extensions', '入れている拡張機能'),
  company('tenant_extension_packages', '取り込んだクルーの中身'),
  company('deliveries', 'アプリからの配信'),
  company('mail_opt_outs', 'メールの配信を止めた相手'),
  company('tenant_connections', '外部のサービスの接続'),
  company('ext_apps', '外部のアプリ'),
  company('effect_reports', '効果の報告'),
  company('ai_usage', 'AI の利用'),
  company('security_signals', '不正の兆し'),
  company('proxy_grants', '運営のサポートの閲覧'),
  company('audit_events', '監査ログ'),

  // ---- 人事・給与（読みやすい帳簿は別に入れる） ----
  hr('hr_employees', '従業員の台帳'),
  hr('hr_employee_photos', '従業員の写真', { pk: 'employee_id', bytes: 'bytes' }),
  hr('hr_terms', '労働条件'),
  hr('hr_family', '家族'),
  hr('hr_tasks', '入社・退社の手続き'),
  hr('att_punches', '打刻'),
  hr('att_closes', '勤怠の締め'),
  hr('leave_grants', '有給の付与'),
  hr('leave_takes', '休み'),
  hr('hr_shift_plans', 'シフトの表'),
  hr('hr_shifts', 'シフト'),
  hr('hr_shift_requests', 'シフトの希望'),
  hr('hr_payroll_profiles', '給与の計算の設定'),
  hr('hr_standard_pay', '標準報酬'),
  hr('pay_runs', '給与の回'),
  hr('pay_slips', '給与の明細'),
  hr('pay_adjustments', '給与の足し引き'),
  hr('pay_bonus_plans', '賞与の予定'),
  hr('yea_declarations', '年末調整の申告'),
  hr('hr_insurance_filings', '社会保険の届'),
  hr('hr_labor_insurance', '労働保険の年度更新'),

  // ---- 会計（電子帳簿保存法の形の書き出しは別に入れる） ----
  books('bk_accounts', '勘定科目'),
  books('bk_entries', '仕訳'),
  books('bk_lines', '仕訳の明細'),
  books('bk_events', '仕訳の変更の記録'),
  books('bk_vouchers', '証憑', { stored: [{ key: (id) => `accounting-voucher-${id}`, name: 'name' }] }),
  books('bk_bank_accounts', '口座'),
  books('bk_bank_rows', '口座の明細'),
  books('bk_rules', '仕訳で覚えたこと'),
  books('bk_shares', '家事按分'),
  books('bk_assets', '固定資産'),
  books('bk_periods', '月の締め'),
  books('bk_closings', '決算の答え'),
  books('bk_returns', '申告の答え'),
  books('bk_outlooks', '年度の見込み'),
  books('bk_loans', '借入と返済の予定表', { stored: [{ key: (id) => `accounting-loan-${id}`, name: 'name' }] }),
  books('bk_cash_plans', 'お金の予定'),
  books('bk_repeats', '毎月の仕訳'),
  books('bk_party_names', '会計の相手の名前'),
  books('bk_opening_parts', '始めの残高の内訳'),
  books('bk_units', '会計の部門'),
  books('bk_unit_marks', '仕訳に付けた部門'),
  books('bk_unit_rules', '部門の覚え'),
  books('bk_budgets', '予算'),
  books('bk_moves', '選んだ打ち手'),
  books('bk_rentals', '貸している物件'),
  books('bk_rental_marks', '仕訳に付けた不動産の印'),
  books('bk_rental_rules', '不動産の覚え'),
  books('bk_filers', '申告の会社の情報'),
  books('bk_deadlines', '申告と届出の期限'),
  books('bk_advice', '経営の相談'),
  books('bk_notes', '経営の相談のメモ'),
  books('bk_tax_answers', '税の質問と答え'),

  // ---- 経費 ----
  expenses('exp_items', '経費'),
  expenses('exp_receipts', '領収書', { stored: [{ key: (id) => `expense-receipt-${id}` }] }),
  expenses('exp_events', '経費の変更の記録'),
  expenses('exp_passes', '通勤の定期'),
];

const LOG = '動いた回数・知らせた印など、仕組みが使う記録';
const KEY = '鍵・端末の登録。ほかで使えず、漏れると害がある';
const CACHE = 'ほかの表や外のサービスから作り直せる控え';

/** 持ち出しに入れない表と、そのわけ。 */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  // 鍵
  ...Object.fromEntries(['connection_secrets', 'tenant_credentials', 'user_connections', 'user_google_connections', 'user_wordpress_connections', 'canva_connections',
    'google_agent_grants', 'google_agent_links', 'google_agent_questions', 'sessions', 'proxy_sessions', 'exp_phones', 'ext_app_bindings', 'ext_app_link_requests', 'hr_badges', 'hr_punch_pins',
    'hr_terminals', 'hr_terminal_pairings', 'reception_devices', 'reception_pairings', 'signage_pairings', 'signage_sources', 'call_urls', 'form_publications',
    'chat_app_hooks', 'inquiry_line_hooks'].map((t) => [t, KEY])),
  // 控え・作り直せるもの
  ...Object.fromEntries(['knowledge_sections', 'user_photos', 'slide_images', 'hr_badge_voices', 'hr_daily_greetings', 'library_folders', 'library_okf_files', 'library_item_origins', 'library_mail_threads',
    'competitor_pages', 'google_contact_links', 'column_signage', 'live_recordings', 'live_recording_parts', 'project_calendar_events', 'extension_calc_checks', 'extension_share_drafts',
    'signage_phrases', 'help_notes'].map((t) => [t, CACHE])),
  // 仕組みの記録
  ...Object.fromEntries(['agent_events', 'ai_usage_alerts', 'bk_bank_files', 'bk_income_deadlines', 'bk_owners', 'bk_state', 'call_entrance_log', 'case_note_runs', 'chat_dm_spaces', 'chat_inbound_messages',
    'chat_last_mentions', 'chat_pending_replies', 'chat_window_bindings', 'company_rule_reviews', 'competitor_jobs', 'connection_health', 'crm_consents', 'crm_forgotten', 'crm_imports', 'crm_import_items', 'decision_issue_states', 'decision_shares',
    'delivery_recipients', 'delivery_state', 'delivery_stops', 'disabled_connector_tools', 'exp_state', 'ext_app_events', 'ext_app_refs', 'ext_app_usage', 'extension_field_removals', 'extension_record_changes',
    'extension_removals', 'extension_rule_firings', 'extension_tidied', 'extension_use_days', 'form_entrance_log', 'google_api_gaps', 'google_api_usage', 'google_contact_prefs', 'google_mcp_usage',
    'help_misses', 'help_ratings', 'hr_alerts', 'hr_calendar_alerts', 'inquiry_line_events', 'inquiry_mail_cursors', 'inquiry_mail_messages', 'inquiry_inboxes', 'inventory_app_receipts', 'law_notices', 'learning_weeks',
    'library_mail_watch', 'library_owner_state', 'library_shares', 'library_thread_watch', 'library_tombstones', 'lookup_deliveries', 'mail_entrance_log', 'mail_learning_weeks', 'mail_signature_cursors',
    'mail_watch', 'mail_window_names', 'memory_candidates', 'notifications', 'project_alerts', 'project_asks', 'project_calendar_prefs', 'project_partner_mails', 'reception_device_presence',
    'reception_voice_days', 'report_export_folders', 'report_export_prefs', 'sales_closing_runs', 'sales_mail_cursors', 'sales_mail_seen', 'sales_watch_runs', 'secretary_reroutes', 'security_suppressions',
    'security_view_counts', 'security_watch_state', 'signage_interrupt_targets', 'signage_interrupts', 'signage_screen_presence', 'signage_stock_notices', 'site_chat_dismissed', 'site_chat_versions',
    'site_comment_watch', 'tenant_extension_versions', 'tool_gaps', 'tenant_closings'].map((t) => [t, LOG])),
  evidence_packages: '運営が証拠として保全したもの。会社の証拠保全は、管理者ページの監査ログから別に取り出せる',
  system_logs: '運営が不具合を調べるためのシステムログ（4 週で消える）',
};

/**
 * 書き出さない列か。鍵・照合のための値・検索のために作り直した値を外す。
 *
 * @param column 列の名前
 */
export function isWithheldColumn(column: string): boolean {
  return column === 'tenant_id' || /(_enc$|(^|_)hash$|secret(?!ary)|csrf|^embed|(^|_)token$|^card_key$|^public_key$|^search_text$|(^|_)digest$)/.test(column);
}

/** よく出る列の、日本語の名前。無い列は、元の名前のまま出す。 */
const COLUMN_LABELS: Readonly<Record<string, string>> = {
  id: 'ID', user_id: '利用者の ID', owner_id: '担当の ID', owner_user_id: '持ち主の ID', created_by: '作った人の ID', updated_by: '直した人の ID', employee_id: '従業員の ID',
  created_at: '作成日時', updated_at: '更新日時', deleted_at: '削除日時', status: '状態', kind: '種類', name: '名前', name_kana: '名前のかな', kana: 'かな', title: '題名', body: '本文', text: '文',
  note: 'メモ', notes: 'メモ', memo: 'メモ', summary: '要約', description: '説明', reason: '理由', message: '依頼', reply: '返事', email: 'メールアドレス', emails: 'メールアドレス', phone: '電話番号', phones: '電話番号',
  address: '住所', postal_code: '郵便番号', company: '会社', department: '部署', category: '分類', tags: 'タグ', source: '元', origin: 'きっかけ', url: 'URL', website: 'サイト', display_name: '表示の名前', roles: '役割',
  subject: '件名', party: '相手', amount: '金額', price: '価格', subtotal: '小計', tax: '税', total: '合計', items: '明細', number: '番号', no: '番号', due_on: '期限', start_on: '開始日', end_on: '終了日',
  start_at: '開始日時', end_at: '終了日時', started_at: '開始日時', ended_at: '終了日時', start_date: '開始日', end_date: '終了日', sent_at: '送信日時', done_at: '済んだ日時', closed_at: '閉じた日時', at: '日時', date: '日付',
  day: '日', month: '月', year: '年', week: '週', issued_on: '発行日', valid_until: '有効期限', file_id: 'ファイルの ID', run_id: '実行の ID', job_id: '依頼の ID', agent_id: '業務の ID', project_id: 'プロジェクトの ID',
  account_id: '相手先・科目の ID', deal_id: '商談の ID', item_id: 'もとの ID', contact_id: '名刺の ID', inquiry_id: '問い合わせの ID', version: '版', scope: '範囲', visibility: '見える範囲', data: '内容', detail: '詳細',
  qty: '数量', unit: '単位', question: '質問', answer: '答え', purpose: '目的', failure_reason: '失敗の理由', confirmed_at: '確定日時', confirmed_by: '確定した人の ID', birth_date: '生年月日', gender: '性別',
  hired_on: '入社日', left_on: '退社日', employment: '雇用の形', gross: '支給の合計', deductions: '控除の合計', net: '差引支給額', lines: '明細', pay_month: '支給の月', pay_date: '支給日', entry_on: '日付',
  side: '借方・貸方', tax_kind: '税の区分', tax_rate: '税率', entry_id: '仕訳の ID', voucher_id: '証憑の ID', payee: '支払先', spent_on: '使った日', session_id: '相談の ID', role: '役割', size: '大きさ', mime: '形式',
  actor_type: '行った者の種類', actor_id: '行った者の ID', action: '操作', target_type: '対象の種類', target_id: '対象の ID', occurred_at: '日時', compartment: '権限区画', extension_id: '拡張機能の ID', table_key: '表',
  settings: '設定', config: '設定', decision: '判断', decided_at: '判断した日時', decided_by: '判断した人の ID', comment: 'コメント', sort: '並び', location: '場所', nickname: '呼び名', points: 'ポイント', birthday: '誕生日',
};

/** 列の見出し。同じ見出しが 2 つにならないよう、元の名前も添える。 */
export function columnLabel(column: string): string {
  const label = COLUMN_LABELS[column];
  return label && label !== 'ID' ? `${label}（${column}）` : label ?? column;
}
