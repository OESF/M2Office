/**
 * @file お知らせから開く画面の道（仕様書 第6.1.6節「お知らせのリンク」）。
 *
 * 画面（お知らせの一覧）とワーカー（Chat への控え）の両方で使うため、ここに置く。
 * 道には画面の種類と、意味を持たない ID だけを載せる。
 */

/** 実行の ID として道に載せてよい形。 */
const RUN_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * お知らせから開く画面の道（`/` から始まる）。
 *
 * @remarks 承認の依頼は承認トレイ、実行に結び付くもの（完了・失敗など）は実行の詳細、在庫の見張りは在庫管理、問い合わせの知らせは問い合わせの記録、
 * クルーの決まりの知らせは本文の最初の記録（クルーの画面）、ほかは最初の画面
 */
export function notificationPath(n: { kind: string; runId: string | null; body?: string }): string {
  if (n.kind === 'approval') return '/approvals';
  // クルーの決まりの知らせは、本文に添えた記録（`/x/{クルー}/…`）を開く（第50.6.2節）。
  // 管理者が確かめて入れるクルーの知らせは、管理者ページの「クルー」を開く（第50.19.5節・第12.1.2節）。
  // 前の版で送った知らせ（`/admin/extensions?…`）も開けるように残す
  if (n.kind === 'extension') {
    const m = /\]\((\/(?:x\/|admin\/(?:crews|extensions))[^()\s]*)\)/.exec(n.body ?? '');
    return m ? m[1]! : '/';
  }
  if (n.kind === 'inventory') return '/inventory';
  if (n.kind === 'signage') return '/signage';
  // 問い合わせの次にやることの知らせは、問い合わせの記録を開く（期限の近い順に並ぶ。第33.7節）
  if (n.kind === 'inquiry') return '/inquiries';
  // 競合を探し終えた・見回り終えた知らせは、競合の分析を開く（第36.18節）
  if (n.kind === 'competitor') return '/competitors';
  // お知らせを出せなかった出し先の知らせは、お知らせの作成を開く（第35.17節）
  if (n.kind === 'announcement') return '/announcements';
  // Webの分析の月の便りは、Webの分析を開く（第34.18節）
  if (n.kind === 'webReview') return '/web-review';
  // コラムの作成のテーマ案・予定表・予約の知らせは、コラムの作成を開く（第32.18.4節）
  if (n.kind === 'column') return '/columns';
  // 契約の期限の知らせは、契約の管理を開く（第38.6節）
  if (n.kind === 'contract') return '/contracts';
  // 予約を管理者が変えた・取り消した・予約できるものを止めた知らせは、予約を開く（第37.10節）
  if (n.kind === 'reservation') return '/reservations';
  // 補助金・助成金の月の案内と締め切りの知らせは、補助金・助成金を開く（第39.7節）
  if (n.kind === 'subsidy') return '/subsidies';
  // 意思決定支援の討論が終わった知らせは、意思決定支援を開く（第43.11.2節「終わったとき」）
  if (n.kind === 'decision') return '/decisions';
  // 会員の週の見立てと LINE の知らせの結果は、会員を開く（第40.18節）
  if (n.kind === 'member') return '/members';
  // 掲示の期間が終わった販促物の知らせは、販促物を開く（第41.8節）
  if (n.kind === 'print') return '/print-designs';
  // 動画ができた・作れなかった知らせは、本文に添えたその動画を開く（第64.13節）
  if (n.kind === 'media') return /\]\((\/media\/[A-Za-z0-9_-]{1,80})\)/.exec(n.body ?? '')?.[1] ?? '/media';
  // 資料の古い版の知らせ（第44.8節）
  if (n.kind === 'library') return '/library';
  // 受付の知らせ（第56.9節）は、本文に添えた来訪の記録（返事の画面）を開く
  if (n.kind === 'reception') {
    const m = /\]\((\/reception\/checkins\/[A-Za-z0-9_-]{1,80})\)/.exec(n.body ?? '');
    return m ? m[1]! : '/reception';
  }
  // 経費の知らせ（第57.7節・第57.3.1節）は、本文に添えた画面（確かめる・アカウントの無い人・自分の経費）を開く
  // 帳簿の知らせ（第58.8節）は、本文に添えた画面（月の締め・経営の相談）を開く
  // 個人事業会計（第61.3節）の知らせは、個人事業会計の画面を開く
  if (n.kind === 'accounting') return /\]\((\/(?:sole-)?accounting(?:\/(?:review|close|books|shares|advice|export|settings))?)\)/.exec(n.body ?? '')?.[1] ?? '/accounting';
  // お客様のフォローの知らせ（第60.7節）は、本文に添えた画面（フォロー・お客様 1 件）を開く
  if (n.kind === 'crmReview') return /\]\((\/crm\/review\/\d{4}-\d{2})\)/.exec(n.body ?? '')?.[1] ?? '/crm/review';
  if (n.kind === 'crm') return /\]\((\/crm(?:\/(?:followups|deals|expired|accounts\/[A-Za-z0-9_-]{1,80}))?)\)/.exec(n.body ?? '')?.[1] ?? '/crm/followups';
  // 会社の決まりの知らせ（第63.8節）は、本文に添えた決まりを開く
  if (n.kind === 'notice') {
    // 会社の決まりと、名刺の削除のお願い（第60.18.10節）
    const m = /\]\((\/(?:rules|cards)\/[A-Za-z0-9_-]{1,80})\)/.exec(n.body ?? '');
    if (m) return m[1]!;
  }
  // プロジェクトの知らせ（第62.7節・第62.8節）は、本文に添えた画面（プロジェクト 1 件・自分の作業）を開く
  if (n.kind === 'project') return /\]\((\/projects(?:\/(?:mine|[A-Za-z0-9_-]{1,80}))?)\)/.exec(n.body ?? '')?.[1] ?? '/projects/mine';
  if (n.kind === 'expense') return /\]\((\/expenses(?:\/(?:review|people))?)\)/.exec(n.body ?? '')?.[1] ?? '/expenses';
  // 急ぎのメールの知らせ（第9.5.1.1節）。メールの画面を開く
  if (n.kind === 'mail') return '/mail';
  // 秘書のメモの知らせ（第10.17.3節）。メモのページを開く（済み・あとでを押せる）
  if (n.kind === 'memo') return '/m/memo';
  // AI の利用の上限の知らせ（第6.6.2節）。会社の分は管理者ページの利用状況、本人の分は個人設定
  if (n.kind === 'usage') return '/admin/usage';
  // 効果のレポートが届いた知らせ（第6.7.13節）。管理者ページのダッシュボードを開く
  if (n.kind === 'effect') return '/admin';
  // 秘書が答えられなかった問いの知らせ（第11.13.6節）。管理者ページの「知識」の「答えられなかった問い」を開く
  if (n.kind === 'knowledgeGap') return '/admin/knowledge/gaps';
  // 会社の決まりに見直すとよいことがある知らせ（第63.19.4節）。管理者ページの「会社の決まり」を開く
  if (n.kind === 'company-rule') return '/admin/knowledge/rules';
  // 制度の変更の知らせ（第59.12.7節）。お知らせの画面を開く（「詳しく」を押せる）
  if (n.kind === 'law') return '/notifications';
  if (n.kind === 'usageSelf') return '/settings';
  // ローカルの形の機械の知らせ（控えの失敗など。第8.6.7節）
  if (n.kind === 'machine') return '/admin/machine';
  // 運営のサポートの閲覧の申請と、終わったあとの知らせ（第23.6.1節）
  if (n.kind === 'support') return '/admin/support';
  if (n.runId && RUN_ID.test(n.runId)) return `/runs/${encodeURIComponent(n.runId)}`;
  return '/';
}
