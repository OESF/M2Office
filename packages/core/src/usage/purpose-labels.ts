/**
 * @file AI の利用の用途の名前（仕様書 第6.6.2節「AI の利用の記録と上限」・第6.7.13節）。
 *
 * 用途は入口が付ける口の名前（`api:<口>`・`worker:<処理>`・`agent:<業務>`・`secretary` など）。管理者ページの利用状況と効果のレポートで、同じ言葉にする。
 */

import { agentDisplayName } from '@m2office/shared';

/** 口の名前（`api:<口>`・`worker:<処理>`）を、利用状況に出す業務の言葉にする。 */
const PURPOSE_LABELS: Record<string, string> = {
  secretary: '秘書', voice: '音声の秘書', other: 'そのほか', worker: '自動の処理', transcribe: '録音の文字起こし',
  'api:columns': 'コラムの作成', 'api:print-designs': '販促物の作成', 'api:media': '画像と動画の作成', 'api:library': 'ナレッジの整理', 'api:site-updates': 'サイトの更新', 'api:competitors': '競合の分析', 'api:cards': '名刺管理',
  'api:inventory': '在庫管理', 'api:signage': 'サイネージ', 'api:announcements': 'お知らせの作成', 'api:inquiries': '問い合わせの記録', 'site-chat': 'サイトのチャット', reception: '受付（声の受付）', 'api:reception': '受付', 'api:expenses': '経費の精算', 'api:accounting': '会計', 'api:crm': '顧客管理', 'worker:crm': '顧客管理（定期の処理）', 'api:projects': 'プロジェクト管理', 'api:company-rules': '会社の決まりづくり', 'worker:projects': 'プロジェクト管理（遅れの見回り）', 'worker:accounting': '会計（定期の処理）', 'expense-entry': '経費の精算（本人のスマホ）', 'worker:expenses': '経費の規程の読み取り',
  'api:web-review': 'Webの分析', 'api:contracts': '契約書の管理', 'api:subsidies': '補助金・助成金', 'api:decisions': '意思決定支援', 'api:members': '会員とポイント',
  'api:hr': '人事・給与', 'api:reservations': '予約', 'api:knowledge': '知識', 'api:files': 'ファイル', 'api:me': '個人設定', 'api:admin': '管理者ページ', 'api:closing': 'データの書き出しと解約',
  'api:effect': '効果のレポート',
  'worker:competitors': '競合の分析（見回り）', 'worker:columns': 'コラムの作成（予定とテーマ案）', 'worker:web-review': 'Webの分析（月の便り）', 'worker:media': '画像と動画の作成（動画）',
  'worker:subsidies': '補助金・助成金（月の調べもの）', 'worker:decisions': '意思決定支援（討論）', 'worker:decision-review': '意思決定支援（報告の点検）', 'worker:decision-follow': '意思決定支援（決めたことの振り返り）', 'worker:knowledge': '秘書が学んだことの整理', 'worker:knowledge-embed': '知識の意味の検索の準備', 'worker:proactive': '秘書の先回り',
  'worker:memory': '会話から覚えること', 'worker:inquiries': '問い合わせの見張り', 'worker:announcements': 'お知らせの作成（予約）',
  'worker:effect': '効果のレポート（毎月）', 'worker:law-watch': '制度の見回り', 'worker:profile': '秘書の本人の像', 'worker:memory-embed': '記憶の意味の検索の準備', 'worker:cases': '秘書の案件ノート', 'worker:library': '資料の整理', 'worker:mail': 'メールの片付け', 'api:mail': 'メールの片付け（下書きの直し）',
  'worker:cards': '名刺管理（読み取り）', 'worker:inventory': '在庫管理（相場と需要の予測）', 'worker:minutes': '議事録の作成・共有（会議の後）', 'worker:schedule': '日程調整（返事の見張り）',
  'worker:sales-mail': '受注と販売の書類（注文書の読み取り）', 'worker:site-chat': 'サイトのチャット（質問の案）', 'worker:extension-prepare': '拡張機能の準備', 'worker:crew-icons': 'クルーのアイコン選び', 'worker:crew-guide': 'クルーの使い方の作成',
  'projects:import': 'プロジェクト管理（表の取り込み）', 'app:knowledge.search': '外部のアプリからの知識の検索', eval: '動作の評価（開発用）',
  'api:sales': '受注と販売の書類', 'api:quotes': '見積書の作成', 'api:briefs': 'ブリーフ', 'api:memos': 'メモと催促', 'api:notices': 'お知らせ', 'api:slide-decks': 'スライドの作成', 'api:slide-themes': 'スライドの作成（テーマ）',
  'api:agents': '業務の一覧', 'api:jobs': '業務の依頼', 'api:runs': '業務の実行', 'api:approvals': '承認', 'api:schedules': '定時実行', 'api:notifications': '通知', 'api:exports': '報告の書き出し', 'api:extension-apps': 'クルーの画面',
  'api:hr-photos': '人事・給与（写真）', 'api:help': 'ヘルプ', 'api:onboarding': 'はじめに行う設定', 'api:debug': 'デバッグモード',
};

/**
 * 用途の名前（業務は業務の名前）。
 *
 * @param purpose 記録の用途（`purposeGroup` でまとめたもの）
 * @param agents 会社で使える業務（業務の名前を引く）
 */
export function purposeLabel(purpose: string, agents: { id: string; name: string }[]): string {
  if (purpose.startsWith('agent:')) {
    const id = purpose.slice(6);
    return agentDisplayName(agents.find((a) => a.id === id)?.name, id);
  }
  // 別の AI による点検と直し（第55.13.7節）。業務の名前に添えて分ける
  const reviewed = /^(review|revise):(.+)$/.exec(purpose);
  if (reviewed) return `${agentDisplayName(agents.find((a) => a.id === reviewed[2])?.name, reviewed[2]!)}（${reviewed[1] === 'review' ? '点検' : '直し'}）`;
  return PURPOSE_LABELS[purpose] ?? (purpose.startsWith('api:') ? `画面の操作（${purpose.slice(4)}）` : purpose.startsWith('worker:') ? `自動の処理（${purpose.slice(7)}）` : purpose);
}
