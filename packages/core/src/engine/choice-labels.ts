/**
 * @file 道具の引数のうち、決まった選択肢（`in`・`won` など）を、確認の画面に出す日本語にする表（仕様書 第9.4節）。
 *
 * 会社が「社内への書き込みも確認する」と決めているとき、道具の引数をそのまま並べると、内部の名前が人の目に触れる。
 * 送る前の中身を自分で組み立てる道具（`prepare`）と、`describe-call.ts` に行のある道具は、ここに要らない。
 * 並べ忘れは `test/describe-choices.test.ts` が見つける。
 */

import { BK_OWNER_MEASURES, BK_RENTAL_KINDS, BK_RENTAL_USES, COMPANY_RULE_LABELS, CRM_ACCOUNT_STATUS_LABELS, CRM_LOST_REASON_LABELS, CRM_RELATION_LABELS, DECISION_CHOICE_LABELS, LIBRARY_SHARE_LABELS, PROJECT_STATUS_LABELS } from '@m2office/shared';

/** お客様から見て、相手の会社が何に当たるか。 */
const CRM_RELATION_NAMES: Record<string, string> = Object.fromEntries(Object.entries(CRM_RELATION_LABELS).map(([k, v]) => [k, v.label]));

const STYLES = { real: 'リアル', illustration: 'イラスト', anime: 'アニメ', fantasy: 'ファンタジー' };
const UNITS = { unit: '使う単位', pack: '仕入れの単位' };
const YES_NO = { yes: 'はい', no: 'いいえ' };

/** `道具の名前.引数の名前` → 選択肢の日本語。 */
const LABELS: Record<string, Record<string, string>> = {
  'memo.add.kind': { todo: 'すること', note: '覚え書き' },
  'memo.update.action': { done: '済みにする', cancel: 'やめる', reopen: '戻す', snooze: 'あとで知らせる', change: '直す' },
  'extensions.share.to': { all: '会社の全員', me: '自分だけ' },
  'inventory.move.kind': { in: '入庫', out: '出庫', transfer: '移動', open: '開封' },
  'inventory.move.unit': UNITS,
  'inventory.move.purpose': { sale: '販売', internal: '社内消費', disposal: '廃棄', other: 'その他' },
  'inventory.reserve.action': { hold: '取り置く', cancel: '取り消す', use: '使ったことにする', teach: '使う品目を覚える' },
  'inventory.mark_discontinued.status': { planned: '終売の予定', ended: '終売' },
  'inventory.record_order.unit': UNITS,
  'columns.cover.kind': { template: '型', ai: 'AI の挿絵', photo: '会社の写真' },
  'columns.cover.style': STYLES,
  'columns.signage_make.kind': { slides: '画像', video: '動画', narrated: 'ナレーション付きスライド' },
  'columns.signage_make.style': STYLES,
  'columns.signage_make.voice': { calm: '落ち着いた声', bright: '明るい声', soft: 'やわらかい声', strong: '力強い声' },
  'media.create.side': { landscape: '横', portrait: '縦', both: '横と縦' },
  'media.create.kind': { image: '画像', video: '動画' },
  'media.create.seconds': { 15: '15 秒', 30: '30 秒', 60: '60 秒' },
  'media.signage.action': { send: '画面に送る', register: '素材に登録するだけ', call_back: '呼び出しの背景にする' },
  'media.signage.replace': YES_NO,
  'site_chat.settings.icon': { logo: '会社のロゴ', chat: '吹き出し' },
  'counterparts.correct.relation': { partner: '取引先', customer: 'お客様', supplier: '仕入先', advisor: '顧問', other: 'その他' },
  'library.share.scope': LIBRARY_SHARE_LABELS,
  'accounting.add_cash.direction': { out: '払った', in: '受け取った' },
  'accounting.filed.kind': {
    'corporate-return': '法人税の申告', 'consumption-return': '消費税の申告', 'corporate-interim': '法人税の中間申告', 'consumption-interim': '消費税の中間申告',
    property: '償却資産の申告（固定資産税）', simple: '簡易課税を選ぶ届出', 'simple-off': '簡易課税をやめる届出', bonus: '役員の賞与の届出', blue: '青色申告の申請',
    extend: '申告の期限を延ばす申請', officer: '役員の報酬の見直し', measure: '選んだ特例', 'food-general': '簡易課税を、この年度からやめる届出',
    'food-taxable': '消費税の課税を選ぶ届出（食料品の特例）', 'income-return': '所得税の確定申告', prepay: '所得税の予定納税', family: '家族の従業員の給与の届出', opening: '開業届',
  },
  'accounting.filed.action': { watch: '知らせに入れる', done: '出した', skip: '今年は出さない', undo: '取り消す' },
  'accounting.plan.kind': { sales: '売上', cost: '費用', pay: '給与', bonus: '賞与', asset: '設備などの買い物' },
  'accounting.plan.change': { more: 'いまより増える', less: 'いまより減る' },
  'accounting.add_repeat.amount_kind': { monthly: '毎月の額', whole: '全体の額' },
  'accounting.set_unit.action': { add: '足すか、所属を結ぶ', stop: 'やめる' },
  'accounting.mark_unit.kind': { party: '相手', account: '科目' },
  'accounting.set_rental.kind': BK_RENTAL_KINDS,
  'accounting.set_tenant.change': { add: '借りている人を足す', rent: '家賃を変える', leave: '出た月を入れる' },
  'accounting.set_tenant.use': BK_RENTAL_USES,
  'accounting.budget_draft.wish': { make: '予算を作る', change: '予算を変える' },
  'accounting.budget_edit.change': { more: '増やす', less: '減らす', set: 'その額にする' },
  'accounting.budget_edit.measure': { percent: '割合', yen_monthly: '毎月の額', yen_whole: '期間の全体の額' },
  'accounting.sole_settings.filing': { blue: '青色申告', white: '白色申告' },
  'accounting.income_outlook.measure': BK_OWNER_MEASURES,
  'accounting.income_answer.item': {
    social: '社会保険料', small: '小規模企業共済・iDeCo などの掛金', life: '生命保険料', earthquake: '地震保険料', gift: '寄附（ふるさと納税を含む）',
    medical_notice: '「医療費のお知らせ」の合計', medical_bill: '医療費の領収書', slip: '源泉徴収票', spouse: '配偶者', relative: '扶養している家族', worker: '家族の従業員',
    payer: '報酬の支払者', prepaid: '予定納税で納めた額', me: '本人のこと', housing_balance: '住宅ローンの年末の残高', loss: '前の年から繰り越した赤字', gift_way: '寄附の引き方', special: '当てはまるもの', checked: '当てはまるものは無いと確かめた',
  },
  'accounting.income_answer.action': { add: '別のものとして足す', replace: '直す', remove: '外す' },
  'accounting.income_answer.credit': { party: '政党・政治資金団体', npo: '認定 NPO 法人', public: '公益法人など（税額控除の証明がある）' },
  'accounting.income_answer.way': { auto: '得な方に任せる', deduct: '所得から引く', credit: '税額から引く' },
  'accounting.income_answer.disability': { none: '障害なし', general: '障害者', special: '特別障害者' },
  'accounting.income_answer.widow': { none: '寡婦・ひとり親ではない', widow: '寡婦', 'single-parent': 'ひとり親' },
  'accounting.income_answer.widow_by': { death: '死別', divorce: '離婚', unknown: '生死不明', missing: '未帰還' },
  'accounting.income_answer.resident': { self: '住民税は自分で納める', salary: '住民税は給与から引く' },
  'decisions.decide.choice': DECISION_CHOICE_LABELS,
  'crm.log.kind': { visited: '訪問', call: '電話', meeting: '打ち合わせ', talk: '会話', memo: '記録だけ' },
  'crm.log.outcome': { won: 'まとまった', lost: 'まとまらなかった' },
  'crm.deal_update.outcome': { won: 'まとまった', lost: 'まとまらなかった' },
  'crm.deal_update.lostReason': CRM_LOST_REASON_LABELS,
  'crm.followup_done.action': { done: '済ませる', add: '足す', quiet: '当分作らない', assign: '担当を替える' },
  'crm.log.relationKind': CRM_RELATION_NAMES,
  'crm.relate.kind': CRM_RELATION_NAMES,
  'crm.account_update.action': { update: '直す', merge: 'まとめる', separate: '分ける' },
  'crm.account_update.status': CRM_ACCOUNT_STATUS_LABELS,
  'crm.visibility.action': { show: '見る', only: 'この人たちだけに見せる', add: '見せる人を足す', remove: '見せる人から外す', company: '会社で共有に戻す' },
  'crm.consent.choice': YES_NO,
  'crm.export.format': { xlsx: 'Excel', csv: 'CSV' },
  'project.update.status': PROJECT_STATUS_LABELS,
  'project.calendar.choice': YES_NO,
  'rules.make.kind': COMPANY_RULE_LABELS,
  'rules.revise.kind': COMPANY_RULE_LABELS,
  'company_design.update.mode': { create: 'AI が作る', import: '取り込む', edit: '直す', restore: '前の版に戻す' },
};

/** 選択肢の日本語。表に無い値は、そのまま返す（人が書いた文を消さないため）。 */
export function choiceLabel(tool: string, arg: string, value: string): string {
  return LABELS[`${tool}.${arg}`]?.[value] ?? value;
}

/** この引数の選択肢の日本語が、表にそろっているか（並べ忘れの確かめ）。 */
export function hasChoiceLabels(tool: string, arg: string, values: string[]): boolean {
  return values.every((v) => LABELS[`${tool}.${arg}`]?.[v] !== undefined);
}
