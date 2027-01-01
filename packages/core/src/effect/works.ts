/**
 * @file 業務ごとの「手作業なら何分・M2Office なら何分」の表（仕様書 第6.7.12節）。推計の削減時間は、この 2 つの差で数える。
 *
 * `work` は、M2Office が無かったら人が手でしていたこと。何の時間かが分からないと、分を見ても確かめようがないため、必ず添える。
 * `after` は、M2Office を使っても人がかける時間（頼む・確かめる・直す）で、AI が動いている時間ではない（待たずにほかの仕事ができる）。
 *
 * 業務を足したら、ここに 1 行足す（ほかの業務に含めて数えるなら {@link EFFECT_WITHIN} に書く）。書き忘れは自動テストが止める。
 * 値は運営の見積もりで、実測ではない。過大に見せないよう控えめに置き、会社ごとに管理者が変えられる。
 */

import type { AgentDefinition, EffectSettings, EffectWork } from '@m2office/shared';

const w = (work: string, before: number, after: number): EffectWork => ({ work, before, after });

/** 公式・内蔵・同梱の業務の既定値。 */
export const EFFECT_WORKS: Readonly<Record<string, EffectWork>> = {
  // メール
  'inbox-triage': w('未読メールを読み分け、返事の要るものに下書きを書く', 20, 5),
  'reply-followup': w('送信済みを見返して返事の無い相手を洗い出し、催促の文を書く', 12, 2),
  // 予定と会議
  minutes: w('記録を読み返して議事録にまとめ、やることを書き出して共有する', 40, 10),
  scheduling: w('参加者の空きを確かめ、候補を出して招待を送る', 17, 2),
  'scheduling-confirm': w('社外の方の返事を読み、予定を作って招待を送る', 11, 1),
  'calendar-register': w('日時と場所を調べ、カレンダーに 1 件ずつ入れる', 6, 1),
  'meeting-prep': w('参加者・前回の決定・資料を探して読み、要点をまとめる', 20, 5),
  'recording-notes': w('録音を聞き直して書き起こし、要点を文書にまとめる', 40, 10),
  // ブリーフ
  'morning-brief': w('予定・やること・メール・承認待ちを、画面ごとに見て回る', 12, 2),
  'weekly-brief': w('今週の予定・期限・受信箱を見て、優先するものを整理する', 23, 3),
  // 資料の作成
  'document-draft': w('構成を考え、報告書や案内文を書いて体裁を整える', 30, 10),
  'sheet-builder': w('数字を集めて表に入れ、集計の式を作る', 20, 5),
  slides: w('テーマを調べ、構成を考えてスライドを 1 枚ずつ作る', 80, 20),
  quote: w('品目と単価を書式に入れ、合計を確かめて PDF にして送る', 25, 5),
  recruiting: w('求人の原稿を書く、応募書類を読み比べて面接の質問を考える', 75, 15),
  'report-export': w('画面の内容を写し、文書や表に貼って体裁を整える', 12, 2),
  // 調べもの
  'knowledge-qa': w('規程や議事録を探して読む、または担当の人に聞いて待つ', 12, 2),
  'secretary-lookup': w('時刻表・道順・過去のメールなどを、探して読み比べる', 12, 2),
  'secretary-plan-report': w('いくつかの仕事の結果を集めて、報告にまとめる', 6, 1),
  'library:desk': w('資料を探して開き、題名や分類を付け直す', 6, 1),
  // 会社の決まり・見た目・クルー
  'company-rules': w('見本を探して読み、自社に合わせて書き直し、抜けを確かめる', 180, 30),
  'company-rules-mail': w('従業員 1 人ずつに、決まりを添えたメールを書いて送る', 15, 2),
  'company-design': w('会社の色や文字の決まりを考え、見本を作って書き出す', 120, 30),
  'extension-builder': w('台帳の項目を考えて表を作り、入力の決まりと一覧を整える', 180, 30),
  // メールと外部のアプリ
  'delivery-send': w('外部のアプリの内容をメールに書き写し、相手に送る', 5, 1),
  // 名刺管理
  'business-cards:import': w('名刺を見ながら、名前・会社・連絡先を入力する', 4, 1),
  'business-cards:update': w('連絡先を探して開き、違うところを直す', 4, 1),
  'business-cards:bulk-mail': w('相手ごとに宛名と本文を変えて、1 通ずつ送る', 35, 5),
  // お客様
  'crm:assist': w('過去のやり取りを探して読み、話したことを記録する', 10, 2),
  'crm:import': w('前の CRM の一覧を見ながら、お客様と商談を入力し直す', 180, 15),
  'crm:followup-mail': w('前に話したことを読み返し、フォローのメールを書く', 15, 3),
  'crm:survey': w('納めたお客様を洗い出し、1 社ずつ様子をうかがうメールを書く', 40, 3),
  // プロジェクト
  'projects:assist': w('作業を洗い出して期日と担当を決め、遅れを確かめる', 30, 5),
  'projects:import': w('ほかの道具の工程表を見ながら、作業と担当と期日を入力し直す', 40, 3),
  'projects:weekly-chat': w('進み具合を集めて週の報告を書き、チームに流す', 30, 5),
  'projects:partner-ask': w('協力者ごとに、進み具合をうかがうメールを書く', 10, 2),
  // 問い合わせ
  'inquiries:record': w('電話や来店の内容を台帳に書き、次にやることを決める', 6, 1),
  'inquiries:lookup': w('台帳や過去のメールから、前の問い合わせを探す', 12, 2),
  'inquiries:reply-draft': w('前のやり取りと資料を確かめて、返事の文を書く', 20, 5),
  'inquiries:reply-send': w('宛先と差出人を確かめて送り、台帳に済みと書く', 6, 1),
  'inquiries:site-chat': w('サイトに来た質問を読み返し、よくある質問に書き足す', 12, 2),
  // 会員とポイント
  'members:desk': w('会員の台帳を引き、ポイントを計算して書き直す', 6, 1),
  'members:line-send': w('送る相手を選び、知らせの文を書いて送る', 25, 5),
  // コラム
  'web-columns:draft': w('テーマを調べ、コラムを書いて、出典と表現を確かめる', 150, 30),
  'web-columns:place': w('WordPress に文と画像を貼り、見出しや体裁を整える', 16, 1),
  'web-columns:cover': w('カバーの画像を探すか作り、大きさを合わせる', 23, 3),
  'web-columns:rules': w('表現の決まりの表を探して書き直し、関わる人に伝える', 6, 1),
  'web-columns:signage': w('コラムを画面 1 枚ずつの画像に作り直す', 35, 5),
  // お知らせと販促
  'announcements:draft': w('出す先ごとに、長さと書き方を変えて文を書く', 40, 10),
  'announcements:publish': w('Web サイト・LINE・サイネージに、1 つずつ載せる', 22, 2),
  'print-designs:desk': w('チラシやポップの案を考え、文と画像を並べて作る', 80, 20),
  'media-studio:desk': w('画面に映す画像の素材を探し、字を入れて画面に登録する', 45, 5),
  'site-updates:edit': w('直すページを探し、文を書き直して見比べる', 20, 5),
  'site-updates:apply': w('WordPress を開いてページを直し、表示を確かめる', 6, 1),
  // Web と競合の分析
  'web-review:ask': w('アクセスの数字を開いて見比べ、直す所を考える', 35, 5),
  'web-review:request': w('直してほしい所をまとめ、制作会社に依頼の文を書く', 18, 3),
  'competitors:find': w('近くの同業を検索して 1 軒ずつ見て、一覧にする', 65, 5),
  'competitors:analyze': w('競合のサイトを見て回り、自社との違いを書き出す', 50, 5),
  // 契約と総務
  'contracts:ledger': w('契約書を開いて相手と期限を台帳に写し、期限を見張る', 12, 2),
  'jp.m2office.legal.contract-review:contract-review': w('契約書を頭から読み、不利な所と抜けを探して書き出す', 60, 15),
  'subsidies:guide': w('国や自治体の募集を探して読み、条件に合うかを確かめる', 70, 10),
  'decisions:consult': w('関わる人が集まって議論し、論点と見立てをまとめる', 150, 30),
  'reception:desk': w('来訪の予定を受付に伝え、記録の帳面をめくって探す', 5, 1),
  'reception:invite': w('来訪者に、場所・時間・受付の方法を書いたメールを送る', 10, 2),
  // 経費と帳簿
  'expenses:desk': w('領収書を見て日付・金額・科目を表に写し、紙を貼る', 10, 2),
  'accounting:desk': w('帳簿を開いて数字を集計し、前の月や前の年と比べる', 30, 5),
  'sole-accounting:desk': w('帳簿を開いて数字を集計し、按分や届出を確かめる', 30, 5),
  'accounting:late-mail': w('入金の無い請求書を明細と見比べ、たずねるメールを書く', 15, 3),
  'sole-accounting:late-mail': w('入金の無い請求書を明細と見比べ、たずねるメールを書く', 15, 3),
  'sole-accounting:income': w('証明書を見ながら、確定申告に要る額と家族のことを書き出す', 20, 3),
  // 販売の書類と受注
  'sales-docs:purchase-order': w('仕入先・品目・金額を書式に入れ、PDF にして送る', 15, 3),
  'sales-docs:delivery-note': w('受注の内容を納品書の書式に写し、PDF にして送る', 10, 2),
  'sales-docs:invoice': w('納品の内容と税を計算して請求書にし、番号を付けて送る', 15, 3),
  'sales-docs:receipt': w('請求と入金を見比べ、領収書を作って送る', 10, 2),
  'sales-docs:acknowledgement': w('注文の内容を注文請書の書式に写し、PDF にして送る', 10, 2),
  'sales-docs:order-intake': w('注文書や電話のメモを読み、受注の台帳に写す', 10, 2),
  // 在庫管理
  'inventory:record': w('品目を探し、入庫や使用の数を在庫の表に書く', 4, 1),
  'inventory:slip': w('納品書を見ながら、1 行ずつ在庫の表に入れる', 12, 2),
  'inventory:order': w('足りない品目を拾い、仕入先への発注のメールを書く', 12, 2),
  // 見本の調べもの
  'jp.m2office.samples.research-slides:research-slides': w('テーマを調べ、出典を控えながらスライドを作る', 80, 20),
  'jp.m2office.samples.deepwiki-research:research': w('公開のリポジトリの資料を読み、答えを文書にまとめる', 25, 5),
};

/**
 * 公式のひな形のクルーの値（ひな形の ID ごと）。会社に写したクルーが時間を持たないとき、元のひな形の値を借りる
 * （アイコンと同じ扱い。すでに写してあるクルーも推計に入る）。
 */
export const EFFECT_TEMPLATE_WORKS: Readonly<Record<string, EffectWork>> = {
  'template.equipment-lending': w('貸し出しの台帳を開いて書き、返す日を過ぎたものを探す', 8, 1),
  'template.inquiry-clerk': w('届いたメールを読み、資料を確かめて返事の文を書く', 20, 5),
  'template.project-checklist': w('案件ごとのやることの表を直し、残りと期限を数える', 8, 1),
  'template.repair-intake': w('受付の台帳に書き、渡す日と進み具合を確かめて答える', 8, 1),
  'template.training-records': w('研修と資格の表に書き、期限の近い人を探す', 8, 1),
  'template.visit-places': w('訪問先の表と地図を開き、次に訪ねる先を決める', 10, 2),
  'template.visitor-log': w('来客と電話のメモを帳面に書き、折り返しが要るものを探す', 5, 1),
};

/** クルーの業務に時間を添える（自分で持っていればそのまま。無ければ元のひな形の値）。 */
export function withTemplateEffect(a: AgentDefinition, copiedFrom: string | undefined): AgentDefinition {
  const effect = copiedFrom ? EFFECT_TEMPLATE_WORKS[copiedFrom] : undefined;
  return effect && a.help && !a.help.effect ? { ...a, help: { ...a.help, effect } } : a;
}

/** 時間を数えない業務と、そのわけ（画面には「数えない業務」として、わけと一緒に出す）。 */
export const EFFECT_WITHIN: Readonly<Record<string, string>> = {
  'decisions:gather': '「意思決定支援」に含めて数えます',
  'mail-reply-send': '自分で送るのと、かかる時間が変わりません',
  'jp.m2office.samples.hello-world:hello': '動きを確かめるための見本です',
};

/** その会社での、業務の時間。 */
export interface EffectWorkOf {
  /** 手でしていたこと（分からなければ業務の説明） */
  work: string;
  /** 手作業なら 1 件に何分か。決まっていなければ `null` */
  before: number | null;
  /** M2Office を使うと 1 件に人が何分かけるか。決まっていなければ `null` */
  after: number | null;
  /** 公式（クルーなら作った人）の値。無ければ `null` */
  official: { before: number; after: number } | null;
  /** 会社で決めた値か */
  customized: boolean;
  /** 時間を数えないわけ（数える業務は空） */
  within: string;
}

/** 業務の時間を引くのに使う、業務の定義の一部。 */
export type EffectAgent = Pick<AgentDefinition, 'id'> & Partial<Pick<AgentDefinition, 'description' | 'help'>>;

/**
 * その会社での業務の時間を返す（会社の値 → 公式か、クルーを作った人の値）。
 *
 * @remarks `minutesPerRun` は第 0.778.0 版より前の設定で、差し引いた後の時間だけを持つ。M2Office での時間を足して、手作業の時間に直す
 */
export function effectWorkOf(settings: EffectSettings, agent: EffectAgent): EffectWorkOf {
  const o = EFFECT_WORKS[agent.id] ?? agent.help?.effect ?? null;
  const official = o ? { before: o.before, after: o.after } : null;
  const work = o?.work ?? agent.description ?? '';
  const within = EFFECT_WITHIN[agent.id] ?? '';
  const own = settings.works?.[agent.id];
  if (own) return { work, ...own, official, customized: true, within: '' };
  const old = settings.minutesPerRun[agent.id];
  if (old !== undefined) {
    const after = official?.after ?? 0;
    return { work, before: old + after, after, official, customized: true, within: '' };
  }
  return { work, before: official?.before ?? null, after: official?.after ?? null, official, customized: false, within };
}

/** 1 件で短くなる時間（分）。決まっていない業務と、数えない業務は 0。 */
export function savedMinutesPerRun(settings: EffectSettings, agent: EffectAgent): number {
  const x = effectWorkOf(settings, agent);
  return x.before === null || x.after === null ? 0 : Math.max(0, Math.round((x.before - x.after) * 10) / 10);
}

/** 手作業の時間の上限（分）。入れ間違いを止めるためのもの。 */
export const EFFECT_MINUTES_MAX = 6000;

/**
 * 会社の設定の値を確かめる。
 *
 * @param known 会社にある業務の ID
 */
export function checkEffectWorks(raw: unknown, known: (id: string) => boolean): { works: Record<string, { before: number; after: number }> } | { error: string } {
  const works: Record<string, { before: number; after: number }> = {};
  for (const [id, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
    if (!known(id)) return { error: `不明なエージェントです: ${id}` };
    const o = (v ?? {}) as Record<string, unknown>;
    const [before, after] = [o['before'], o['after']].map((n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : NaN)) as [number, number];
    if (!(before >= 0 && before <= EFFECT_MINUTES_MAX && after >= 0 && after <= EFFECT_MINUTES_MAX)) return { error: `時間は 0〜${EFFECT_MINUTES_MAX.toLocaleString('ja-JP')} 分で入れてください` };
    if (after > before) return { error: 'M2Office での時間が、手作業の時間より長くなっています' };
    works[id] = { before, after };
  }
  return { works };
}

/**
 * クルーの前書きの `m2office-effect`（「手でしていたこと | 手作業の分 | M2Office での分」）を読む。形が違えば `null`。
 */
export function parseEffectWork(text: string | undefined): EffectWork | null {
  const parts = (text ?? '').split('|').map((x) => x.trim());
  if (parts.length !== 3 || !parts[0] || !/^\d+(\.\d)?$/.test(parts[1]!) || !/^\d+(\.\d)?$/.test(parts[2]!)) return null;
  const [before, after] = [Number(parts[1]), Number(parts[2])];
  return after <= before && before <= EFFECT_MINUTES_MAX ? { work: parts[0].slice(0, 80), before, after } : null;
}
