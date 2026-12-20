/**
 * @file 勘定科目内訳明細書（仕様書 第58.19.3.1節、ADR-0184）を、帳簿と会社の答えから作る。**推論に計算させない。**
 *
 * - 額は帳簿からだけ出す。会社が分けて書いた行（品目・手形・事業所・役員）があれば、足りない分を「残り」の行に入れて、合計を決算書と合わせる
 * - 1 件ずつ書く額の決まりは、国税庁の「レコードの内容及び留意事項」（2024 年 3 月から後に終わる年度の版）に従う
 * - 分からない欄は空けておき、推測で埋めない
 */

import {
  BK_DETAIL_TABLES, bkDetailTable, bkMonthEnd, bkNamed, bkIs, bkActsAs,
  type BkAccount, type BkCorpAnswers, type BkCorpDetails, type BkDetailCells, type BkDetailColumn, type BkDetailId, type BkDetailRow, type BkDetailSheet, type BkEntry, type BkFiler, type BkReturnSheet,
} from '@m2office/shared';
import { bookLines, trialBalance } from '../calc.js';
import type { ClosingBuilt } from '../closing-service.js';
import { isDay, obj, str } from './common.js';

/** 内訳明細書と概況説明書の材料。 */
export interface DetailSource {
  b: ClosingBuilt;
  /** 帳簿を付け始めてから、年度の終わりまでの仕訳（古い順。取り消したものを除く） */
  entries: BkEntry[];
  answers: BkCorpAnswers;
  filer: BkFiler;
  /** 現金と預金の科目 */
  cash: ReadonlySet<string>;
  /** 請求書の宛先と、受け取った書類から分かった、相手の所在地と登録番号（相手の名前は {@link partyId}） */
  known: ReadonlyMap<string, { address?: string; number?: string }>;
  /** 給与を払った人数（仕訳の月ごと。会社の合計だけ） */
  staff: ReadonlyMap<string, number>;
}

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const sum = <T>(l: readonly T[], f: (x: T) => number): number => l.reduce((n, x) => n + f(x), 0);
/** 相手の名前を、空白の違いを除いてそろえる。 */
export const partyId = (s: string): string => s.normalize('NFKC').replace(/\s+/g, '').slice(0, 80);
/** 1 つの内訳書に書く件数の上限（100 件目に残りをまとめる）。 */
const MOST = 99;
const REST = 'その他';

/** 科目の分け方。会社が足した科目も、名前で当てる。 */
export const accountKinds = (accounts: BkAccount[]) => {
  const asset = (a: BkAccount) => a.section === 'current-asset' || a.section === 'fixed-asset';
  const debt = (a: BkAccount) => a.section === 'current-liability' || a.section === 'fixed-liability';
  const by = (f: (a: BkAccount) => boolean) => accounts.filter(f);
  const stockName = /商品|製品|仕掛|原材料|材料|貯蔵|棚卸|未成工事支出/;
  return {
    notesIn: by((a) => asset(a) && bkNamed(a, /受取手形|電子記録債権/)),
    trade: by((a) => asset(a) && (bkActsAs(a, 'receivable') || bkNamed(a, /売掛|完成工事未収/))),
    receivables: by((a) => asset(a) && (bkActsAs(a, 'receivable') || bkNamed(a, /売掛|未収/))),
    suspense: by((a) => asset(a) && bkNamed(a, /仮払金|前払金|前渡金|立替金/)),
    loans: by((a) => asset(a) && bkNamed(a, /貸付/)),
    stock: by((a) => asset(a) && bkNamed(a, stockName)),
    securities: by((a) => asset(a) && bkNamed(a, /有価証券|出資金|投資/)),
    land: by((a) => a.section === 'fixed-asset' && bkNamed(a, /土地|借地権/)),
    notesOut: by((a) => debt(a) && bkNamed(a, /支払手形|電子記録債務/)),
    payables: by((a) => debt(a) && (bkActsAs(a, 'payable') || bkActsAs(a, 'accrued') || bkActsAs(a, 'salary-payable') || bkNamed(a, /買掛|未払/)) && !bkNamed(a, /法人税|消費税|配当|役員賞与/)),
    dividendsDue: by((a) => debt(a) && bkNamed(a, /未払配当/)),
    bonusesDue: by((a) => debt(a) && bkNamed(a, /未払役員賞与/)),
    received: by((a) => debt(a) && bkNamed(a, /仮受金|前受|預り/)),
    borrowings: by((a) => debt(a) && bkNamed(a, /借入/)),
    officerPay: by((a) => bkActsAs(a, 'officer-pay') || bkNamed(a, /役員報酬|役員賞与/) && a.section === 'sga'),
    salaries: by((a) => a.section === 'sga' && (bkActsAs(a, 'salary') || bkActsAs(a, 'bonus') || bkNamed(a, /給料|給与|賞与|雑給|手当/)) && !bkNamed(a, /役員|退職/)),
    wages: by((a) => a.section === 'cogs' && bkNamed(a, /賃金|労務費|給料|給与|賞与|雑給/) && !bkNamed(a, /退職|福利/)),
    rents: by((a) => (a.section === 'sga' || a.section === 'cogs') && (bkIs(a, 'rent') || bkNamed(a, /地代|家賃|賃借/))),
    interestIn: by((a) => a.section === 'other-income' && bkNamed(a, /受取利息/)),
    interestOut: by((a) => a.section === 'other-expense' && bkNamed(a, /支払利息|支払利子|割引料/)),
    gains: by((a) => a.section === 'special-income' || (a.section === 'other-income' && !bkNamed(a, /受取利息|受取配当/))),
    losses: by((a) => a.section === 'special-loss' || (a.section === 'other-expense' && !bkNamed(a, /支払利息|支払利子|割引料/)) || (a.section === 'sga' && bkNamed(a, /貸倒損失/))),
  };
};

/** 科目と相手ごとの額。 */
interface PartySum { account: BkAccount; party: string; amount: number; memo: string; top: number }

/** 帳簿から、行を作るための引き方。 */
function reader(s: DetailSource) {
  const { b, entries } = s;
  const { from, to } = b.view;
  const { accounts, settings } = { accounts: b.books.accounts, settings: b.ledger.settings };
  const trial = new Map(trialBalance(b.ledger, b.began, to, true).rows.map((r) => [r.accountId, r]));
  /** 相手の名前は、請求書などの印ごとにそろえる（入金の摘要の名前は、請求先の名前と違うことがある） */
  const owner = new Map<string, string>();
  for (const e of entries) for (const l of e.lines) if (l.ref && e.party && !owner.has(l.ref)) owner.set(l.ref, e.party);
  /** 年度の終わりの残り（貸借対照表の科目）か、年度の動き（損益計算書の科目）を、相手ごとに足す。 */
  const parties = (list: BkAccount[], o: { year?: boolean; who?: (e: BkEntry, ref: string) => string } = {}): PartySum[] => {
    const byId = new Map(list.map((a) => [a.id, a]));
    const map = new Map<string, PartySum>();
    for (const e of entries) {
      if (o.year && (e.date < `${from}-01` || e.source === 'opening')) continue;
      for (const { line, ...l } of bookLines(e.lines, settings, accounts)) {
        const account = byId.get(l.accountId);
        if (!account) continue;
        const credit = /liability|income|sales|equity/.test(account.section);
        const n = (l.side === 'credit') === credit ? l.amount : -l.amount;
        const party = (o.who?.(e, line.ref) ?? ((line.ref && owner.get(line.ref)) || e.party)).trim();
        const k = `${account.id}|${partyId(party)}`;
        const x = map.get(k) ?? { account, party, amount: 0, memo: '', top: 0 };
        x.amount += n;
        if (n > x.top && e.memo) { x.top = n; x.memo = e.memo; }
        map.set(k, x);
      }
    }
    const rows = [...map.values()].filter((x) => x.amount !== 0);
    if (o.year) return rows;
    // 始めの残高に相手が無いと、入金した相手の残りがマイナスになる。相手の分からない額と相殺する
    const out: PartySum[] = [];
    for (const account of list) {
      const mine = rows.filter((x) => x.account.id === account.id);
      const lost = sum(mine.filter((x) => !x.party || x.amount < 0), (x) => x.amount);
      out.push(...mine.filter((x) => x.party && x.amount > 0), ...(lost !== 0 ? [{ account, party: '', amount: lost, memo: '', top: 0 }] : []));
    }
    return out;
  };
  const closing = (list: BkAccount[]): number => sum(list, (a) => trial.get(a.id)?.closing ?? 0);
  /** 年度の中の、費用と収益の額（科目の正の側で） */
  const year = (list: BkAccount[]): number => sum(list, (a) => { const r = trial.get(a.id); return r ? r.closing - r.opening : 0; });
  return { trial, parties, closing, year };
}

/** 会社の答えと、請求書などから分かったことを重ねる。 */
function filler(s: DetailSource) {
  const { parties, fills } = s.answers.details;
  return (id: BkDetailId, key: string, party: string, auto: BkDetailCells, o: { rest?: boolean } = {}): BkDetailRow => {
    const known = party ? s.known.get(partyId(party)) : undefined;
    const told = party ? parties[partyId(party)] : undefined;
    const columns = new Set(bkDetailTable(id).columns.map((c) => c.id));
    const base = { ...auto, ...(known ?? {}), ...(told ?? {}) };
    const cells = Object.fromEntries(Object.entries({ ...base, ...(fills[id]?.[key] ?? {}) }).filter(([k, v]) => columns.has(k) && v !== '' && v !== undefined)) as BkDetailCells;
    return { key, cells, party, added: false, rest: !!o.rest };
  };
}

const amountOf = (r: BkDetailRow): number => Number(r.cells['amount'] ?? 0);

/** 内訳明細書を作る。`todo` は、申告のファイルを作る前に直すこと。 */
export function corporateDetails(s: DetailSource): { sheets: BkDetailSheet[]; todo: string[]; notes: string[]; /** 従業員の給料と賞与・売上原価の賃金（会社の合計） */ people: { salaries: number; wages: number } } {
  const { b, answers: a, filer } = s;
  const { view } = b;
  const { from, to } = view;
  const r = reader(s);
  const k = accountKinds(b.books.accounts);
  const row = filler(s);
  const todo: string[] = [];
  const notes: string[] = [];
  const rows = new Map<BkDetailId, BkDetailRow[]>();
  const put = (id: BkDetailId, list: BkDetailRow[]) => { rows.set(id, list); };
  const added = (id: BkDetailId): BkDetailRow[] => (a.details.rows[id] ?? []).map((cells, n) => ({ key: `+${n}`, cells, party: '', added: true, rest: false }));
  const isKin = (party: string) => !!party && !!a.details.parties[partyId(party)]?.['relation'];

  /** 額の決まりに当たるものを 1 件ずつにし、残りを科目ごとにまとめる。 */
  const listed = (id: BkDetailId, list: PartySum[], o: { least: number; five?: boolean; always?: (x: PartySum) => boolean }): BkDetailRow[] => {
    const named = list.filter((x) => x.party).sort((x, y) => y.amount - x.amount);
    let big = named.filter((x) => x.amount >= o.least || isKin(x.party) || o.always?.(x));
    if (o.five && named.filter((x) => x.amount >= o.least).length < 5) big = named.filter((x, n) => n < 5 || big.includes(x));
    big = big.slice(0, MOST);
    const rest = new Map<string, { account: BkAccount; amount: number; count: number }>();
    for (const x of list) if (!big.includes(x)) { const c = rest.get(x.account.id) ?? { account: x.account, amount: 0, count: 0 }; rest.set(x.account.id, { ...c, amount: c.amount + x.amount, count: c.count + (x.party ? 1 : 0) }); }
    const lost = sum(list.filter((x) => !x.party && x.amount >= o.least), (x) => x.amount);
    if (lost > 0) notes.push(`${BK_DETAIL_TABLES[id].label}に、相手の分からない額（${yen(lost)}）があります。仕訳に相手の名前を入れると、1 件ずつ並びます`);
    return [...big.map((x) => row(id, `${x.account.id}|${partyId(x.party)}`, x.party, { account: x.account.name, name: x.party, amount: x.amount })),
      ...[...rest.values()].filter((x) => x.amount !== 0).map((x) => row(id, `${x.account.id}|`, '', { account: x.account.name, name: REST, amount: x.amount, ...(x.count > 0 ? { memo: `${x.count} 件の合計` } : {}) }, { rest: true }))];
  };
  /** 会社が分けて書いた行と、科目の残り。 */
  const divided = (id: BkDetailId, accounts: BkAccount[], auto: (x: BkAccount) => BkDetailCells): BkDetailRow[] => {
    const mine = added(id).map((x) => (accounts[0] && id === 'stock' && !x.cells['account'] ? { ...x, cells: { account: accounts[0].name, ...x.cells } } : x));
    const total = r.closing(accounts);
    if (accounts.length === 0 || (total === 0 && mine.length === 0)) return mine;
    const left = total - sum(mine, amountOf);
    if (left < 0) todo.push(`${BK_DETAIL_TABLES[id].label}の内訳の合計（${yen(total - left)}）が、帳簿の残り（${yen(total)}）より多くなっています`);
    // 科目が 1 つなら残りはその科目、いくつもあれば科目ごとに引く
    const rest = accounts.map((x) => ({ x, n: r.closing([x]) - sum(mine.filter((m) => accounts.length === 1 || m.cells['account'] === x.name), amountOf) }));
    const exact = sum(rest, (x) => x.n) === left && rest.every((x) => x.n >= 0);
    return [...mine, ...(exact ? rest.filter((x) => x.n !== 0).map(({ x, n }) => row(id, x.id, '', { ...auto(x), amount: n }, { rest: true })) : left > 0 ? [row(id, 'rest', '', { ...auto(accounts[0]!), amount: left }, { rest: true })] : [])];
  };

  // ---- ① 預貯金 ----
  const banks = new Map(b.books.banks.filter((x) => x.kind === 'bank').map((x) => [x.accountId, x]));
  put('deposits', b.books.accounts.filter((x) => s.cash.has(x.id) && x.role !== 'cash' && r.closing([x]) !== 0).map((x) => {
    const bank = banks.get(x.id);
    const said = `${bank?.name ?? ''}${x.name}`;
    const kind = ['普通', '当座', '定期', '通知', '外貨'].find((w) => said.includes(w));
    return row('deposits', x.id, '', { ...(bank ? { bank: bank.name.slice(0, 11) } : {}), ...(kind ? { kind: `${kind}預金` } : {}), amount: r.closing([x]) });
  }));

  // ---- ②③④⑤⑥ ----
  put('notesIn', divided('notesIn', k.notesIn, () => ({ name: REST })));
  put('receivables', listed('receivables', r.parties(k.receivables), { least: 500_000, five: true }));
  put('suspense', listed('suspense', r.parties(k.suspense), { least: 500_000 }));
  const interest = (accounts: BkAccount[]) => { const m = new Map<string, number>(); for (const x of r.parties(accounts, { year: true })) m.set(partyId(x.party), (m.get(partyId(x.party)) ?? 0) + x.amount); return m; };
  /** 貸した相手・借りた相手ごと（科目は分けない）。利息だけがある相手も、3 万円以上なら並べる。 */
  const money = (id: 'loans' | 'borrowings', accounts: BkAccount[], paid: Map<string, number>): BkDetailRow[] => {
    const by = new Map<string, PartySum>();
    for (const x of r.parties(accounts)) {
      // 役員借入金の相手が書かれていなければ、役員が 1 人の会社では代表者とみなす
      const party = x.party || (id === 'borrowings' && bkNamed(x.account, /役員/) && (a.details.rows.officers ?? []).length === 0 ? filer.representative : '');
      const c = by.get(partyId(party));
      by.set(partyId(party), c ? { ...c, amount: c.amount + x.amount } : { ...x, party });
    }
    if (id === 'borrowings' && by.size === 1 && paid.size > 0) { const only = [...by.keys()][0]!; paid = new Map([[only, sum([...paid.values()], (x) => x)]]); }
    for (const [key, n] of paid) if (key && n >= 30_000 && !by.has(key) && (id === 'borrowings' || a.details.parties[key]?.['relation'])) by.set(key, { account: accounts[0] ?? b.books.accounts[0]!, party: key, amount: 0, memo: '', top: 0 });
    const list = [...by.entries()].sort(([, x], [, y]) => Number(!x.party) - Number(!y.party) || y.amount - x.amount);
    const big = list.filter(([key, x], n) => id === 'borrowings' ? n < MOST : !x.party || x.amount >= 500_000 || isKin(x.party) || (paid.get(key) ?? 0) >= 30_000).slice(0, MOST);
    const rest = list.filter((x) => !big.includes(x));
    return [...big.map(([key, x]) => row(id, key || 'unknown', x.party, { ...(x.party ? { name: x.party } : {}), amount: x.amount, ...(paid.get(key) ? { interest: paid.get(key)! } : {}) })),
      ...(rest.length > 0 ? [row(id, 'rest', '', { name: REST, amount: sum(rest, ([, x]) => x.amount), ...(sum(rest, ([key]) => paid.get(key) ?? 0) ? { interest: sum(rest, ([key]) => paid.get(key) ?? 0) } : {}) }, { rest: true })] : [])];
  };
  put('loans', money('loans', k.loans, interest(k.interestIn)));
  put('stock', divided('stock', k.stock, (x) => ({ account: x.name, item: `${x.name}一式` })));
  put('securities', divided('securities', k.securities, (x) => ({ section: 'その他', kind: x.name.slice(0, 10) })));

  // ---- ⑦ 土地と建物 ----
  const entryParty = new Map(s.entries.map((e) => [e.id, e.party]));
  const inYear = (d: string) => d.slice(0, 7) >= from && d.slice(0, 7) <= to;
  const assets = view.assets.filter((x) => x.kind === 'land' || x.kind === 'building');
  const property = assets.map((x) => {
    const sold = x.disposal && inYear(x.disposal.on) ? x.disposal : null;
    const bought = !sold && inYear(x.acquiredOn);
    const party = bought && x.entryId ? entryParty.get(x.entryId) ?? '' : '';
    return row('property', x.id, party, {
      kind: x.kind === 'land' ? '土地' : '建物', amount: x.year.closing, ...(sold ? { on: sold.on, reason: sold.kind === 'sale' ? '売却' : '除却', cost: x.cost, before: x.year.removed, since: x.acquiredOn.slice(0, 7) } : bought ? { on: x.acquiredOn, reason: '取得', cost: x.cost } : {}), ...(party ? { name: party } : {}),
    });
  });
  // 土地は償却しないので、台帳に入れていないことがある
  for (const x of k.land) { const left = r.closing([x]) - sum(assets.filter((y) => y.accountId === x.id), (y) => y.year.closing); if (left > 0) property.push(row('property', x.id, '', { kind: x.name.slice(0, 10), amount: left })); }
  put('property', property);

  // ---- ⑧⑨⑩⑪ ----
  put('notesOut', divided('notesOut', k.notesOut, () => ({ name: REST })));
  put('payables', listed('payables', r.parties(k.payables), { least: 500_000, five: true }));
  for (const id of ['dividendsDue', 'bonusesDue'] as const) put(id, k[id].filter((x) => r.closing([x]) !== 0).map((x) => row(id, x.id, '', { amount: r.closing([x]) })));
  const held = withheld(s, k.received);
  const kindsOf = (e: BkEntry, ref: string): string => { const m = /^withheld:(\w+):/.exec(ref); return m ? { social: '社会保険料（従業員の分）', labor: '雇用保険料（従業員の分）', tax: '源泉所得税', resident: '住民税（従業員の分）', other: '給与からのほかの控除' }[m[1]!] ?? e.party : /源泉|所得税/.test(e.memo) && e.lines.some((l) => k.received.some((x) => x.id === l.accountId && bkNamed(x, /預り/))) ? '源泉所得税' : e.party; };
  put('received', listed('received', r.parties(k.received, { who: kindsOf }), { least: 500_000, always: (x) => x.party === '源泉所得税' }));
  put('withheldTax', held.map((x) => row('withheldTax', `${x.month}|${x.kind}`, '', { month: x.month, kind: x.kind, amount: x.amount })));
  const paid = interest(k.interestOut);
  const borrowed = money('borrowings', k.borrowings, paid);
  put('borrowings', borrowed);
  const interestYear = r.year(k.interestOut);
  const interestRows = sum(borrowed, (x) => Number(x.cells['interest'] ?? 0));
  if (borrowed.length > 0 && interestRows !== interestYear) notes.push(`⑪ 借入金の利子の合計（${yen(interestRows)}）が、帳簿の支払利息（${yen(interestYear)}）と違います。借入先ごとの利子を入れてください`);

  // ---- ⑬ 事業所 ----
  const sales = r.year(b.books.accounts.filter((x) => x.section === 'sales'));
  const stock = r.closing(k.stock);
  const offices = added('offices');
  const main = { sales: sales - sum(offices, (x) => Number(x.cells['sales'] ?? 0)), stock: stock - sum(offices, (x) => Number(x.cells['stock'] ?? 0)) };
  if (main.sales < 0 || main.stock < 0) todo.push('⑬ 事業所ごとの売上高か棚卸の合計が、決算書より多くなっています');
  put('offices', [row('offices', 'main', '', { name: filer.name || '本社', address: filer.address, manager: filer.representative, relation: '本人', business: a.overview.values.business?.slice(0, 30) || a.business, ...main }), ...offices]);

  // ---- ⑭ 役員 ----
  const officerPay = r.year(k.officerPay);
  const officers = added('officers');
  const PAY = ['fixed', 'notified', 'performance', 'other'] as const;
  const payOf = (x: BkDetailRow, keys: readonly string[]) => sum(keys, (c) => Number(x.cells[c] ?? 0));
  const others = sum(officers, (x) => payOf(x, PAY));
  const excess = Math.min(Math.max(0, view.answers.officerExcess ?? view.officer.excess), Math.max(0, officerPay - others));
  // 代表者の「届け出た賞与」などを会社が入れたら、毎月の報酬はその残りになる
  const told = a.details.fills.officers?.['main'] ?? {};
  const monthly = officerPay - others - (told['other'] === undefined ? excess : 0) - sum(['notified', 'performance', 'other'], (c) => Number(told[c] ?? 0));
  const president = row('officers', 'main', '', { role: '01', name: filer.representative, relation: '01', address: a.representativeAddress, full: '1', ...(monthly > 0 ? { fixed: monthly } : {}), ...(excess > 0 ? { other: excess } : {}) });
  const team = [president, ...officers];
  put('officers', team);
  const paidOfficers = sum(team, (x) => payOf(x, PAY));
  if (paidOfficers !== officerPay) todo.push(`⑭ 役員ごとの額の合計（${yen(paidOfficers)}）を、帳簿の役員報酬（${yen(officerPay)}）に合わせてください（使用人の職務の分と退職金は除きます）`);
  if (officers.some((x) => !x.cells['name'] || !x.cells['address'] || !x.cells['role'] || !x.cells['relation'] || !x.cells['full'])) todo.push('⑭ 役員の役職・名前・関係・住所・勤め方を入れてください');
  const employee = sum(team, (x) => payOf(x, ['employee']));
  const extra = (key: 'familySalary' | 'familyWages') => Number(a.overview.values[key] ?? 0);
  const salaries = r.year(k.salaries) - employee;
  const wages = r.year(k.wages);
  if (salaries < 0) todo.push('⑭ 使用人の職務の分が、帳簿の給料手当と賞与より多くなっています');
  if (extra('familySalary') > Math.max(0, salaries) || extra('familyWages') > wages) todo.push('概況説明書の、代表者の家族の給料か賃金が、帳簿の額より多くなっています');

  // ---- ⑮⑯ ----
  const first = b.began > from ? `${b.began}-01` : `${from}-01`;
  const rentMemo = (x: PartySum) => (/地代|土地/.test(x.memo + x.account.name.replace('地代家賃', '')) ? '地代' : '家賃');
  put('rents', mergeParties(r.parties(k.rents, { year: true })).filter((x) => x.amount > 0).sort((x, y) => y.amount - x.amount).slice(0, 100).map((x) => row('rents', partyId(x.party) || 'unknown', x.party, { kind: rentMemo(x), ...(x.party ? { name: x.party } : {}), from: first, to: bkMonthEnd(to), amount: x.amount })));
  put('keyMoney', added('keyMoney'));
  put('royalties', added('royalties'));
  for (const id of ['gains', 'losses'] as const) {
    put(id, r.parties(k[id], { year: true }).filter((x) => x.amount >= 100_000 || (id === 'gains' && x.amount > 0 && /還付/.test(x.memo))).sort((x, y) => y.amount - x.amount).slice(0, 100)
      .map((x) => row(id, `${x.account.id}|${partyId(x.party) || 'unknown'}`, x.party, { account: x.account.name, ...(x.memo ? { what: x.memo.slice(0, 30) } : {}), ...(x.party ? { name: x.party } : {}), amount: x.amount })));
  }

  const sheets = (Object.keys(BK_DETAIL_TABLES) as BkDetailId[]).filter((id) => rows.get(id)!.length > 0 || bkDetailTable(id).always).map((id): BkDetailSheet => {
    const list = rows.get(id)!;
    const t = bkDetailTable(id);
    return { id, rows: list, totals: Object.fromEntries(t.columns.filter((c) => c.kind === 'yen').map((c) => [c.id, sum(list, (x) => Number(x.cells[c.id] ?? 0))])), gaps: sum(list, (x) => gapsOf(t.columns, x)) };
  });
  return { sheets, todo, notes, people: { salaries: r.year(k.salaries), wages } };
}

/** 科目が違っても、相手が同じなら 1 つにまとめる。 */
function mergeParties(list: PartySum[]): PartySum[] {
  const m = new Map<string, PartySum>();
  for (const x of list) { const c = m.get(partyId(x.party)); m.set(partyId(x.party), c ? { ...c, amount: c.amount + x.amount, ...(x.top > c.top ? { memo: x.memo, top: x.top } : {}) } : x); }
  return [...m.values()];
}

/** 空いている欄の数。番号が入っていれば、所在地は省ける（国税庁の留意事項）。まとめた行は数えない。 */
function gapsOf(columns: BkDetailColumn[], r: BkDetailRow): number {
  if (r.rest) return 0;
  const has = (id: string) => r.cells[id] !== undefined && r.cells[id] !== '';
  const either = columns.some((c) => c.id === 'number' && c.label !== '口座番号') && columns.some((c) => c.id === 'address');
  return columns.filter((c) => !c.optional && c.kind !== 'yen' && !has(c.id) && (!c.book || c.id === 'name') && !(either && (c.id === 'number' || (c.id === 'address' && has('number'))))).length;
}

/** 預かっている源泉所得税の、払った月ごとの残り。印の無い納付は、古い月から順に充てる。 */
function withheld(s: DetailSource, accounts: BkAccount[]): { month: string; kind: string; amount: number }[] {
  const ids = new Set(accounts.filter((a) => bkNamed(a, /預り/)).map((a) => a.id));
  const map = new Map<string, { month: string; kind: string; amount: number }>();
  let loose = 0;
  for (const e of s.entries) {
    for (const l of e.lines) {
      const m = /^withheld:tax:(\d{4}-\d{2})/.exec(l.ref);
      if (!ids.has(l.accountId) || l.ref.startsWith('withheld:') !== !!m || (!m && !/源泉|所得税/.test(e.memo))) continue;
      const n = l.side === 'credit' ? l.amount : -l.amount;
      if (!m && n < 0) { loose -= n; continue; }
      const [month, kind] = [m?.[1] ?? e.date.slice(0, 7), m ? '1' : /報酬|料金/.test(e.memo) || !/給/.test(e.memo) ? '3' : '1'];
      const k = `${month}|${kind}`;
      map.set(k, { month, kind, amount: (map.get(k)?.amount ?? 0) + n });
    }
  }
  const list = [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
  for (const x of list) { const n = Math.min(loose, Math.max(0, x.amount)); x.amount -= n; loose -= n; }
  return list.filter((x) => x.amount > 0);
}

// ---- 会社の答えを受け取る ---------------------------------------------------------------------------

const LIMIT = 1_000_000_000_000;
/** 欄の値を、読める形だけ受け取る。空と読めないものは `undefined`。 */
export function detailValue(c: Pick<BkDetailColumn, 'kind' | 'max' | 'decimals' | 'options' | 'id'>, v: unknown): string | number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  if (c.kind === 'yen') { const n = Number(v); return Number.isSafeInteger(n) && Math.abs(n) <= LIMIT && n !== 0 ? n : undefined; }
  if (c.kind === 'number') { const n = Number(v); const p = 10 ** (c.decimals ?? 0); return Number.isFinite(n) && n >= 0 && n < 10 ** (c.max ?? 9) ? Math.round(n * p) / p : undefined; }
  if (c.kind === 'day') return isDay(v) ? v : undefined;
  if (c.kind === 'month') return typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : undefined;
  if (c.kind === 'pick') return Object.hasOwn(c.options ?? {}, String(v)) ? String(v) : undefined;
  const t = str(v, c.max ?? 30);
  if (c.id !== 'number') return t || undefined;
  // 番号: 登録番号は T と 13 桁。口座番号は数字だけ
  const d = t.normalize('NFKC').toUpperCase().replace(/[^T\d]/g, '');
  return (c.max === 14 && /^T\d+$/.test(d) ? d.slice(0, 14) : d.replace(/T/g, '').slice(0, 14)) || undefined;
}

const cellsOf = (id: BkDetailId, v: unknown): BkDetailCells => {
  const o = obj(v);
  return Object.fromEntries(bkDetailTable(id).columns.flatMap((c): [string, string | number][] => { const x = detailValue(c, o[c.id]); return x === undefined ? [] : [[c.id, x]]; }));
};

/**
 * 1 つの表の答えを重ねる。`rows` は帳簿から作った行に足した値、`added` は会社が足した行のすべて（置き換える）。
 * 相手の情報（所在地・番号・関係）は、相手の名前ごとに残して、どの内訳書でも使う。
 */
export function mergeDetail(cur: BkCorpDetails, patch: unknown): BkCorpDetails {
  const p = obj(patch);
  const id = String(p['table']) as BkDetailId;
  if (!Object.hasOwn(BK_DETAIL_TABLES, id)) return cur;
  const t = bkDetailTable(id);
  const next = structuredClone(cur);
  if (Array.isArray(p['rows'])) {
    const fills = { ...(next.fills[id] ?? {}) };
    for (const x of p['rows'].slice(0, 200).map(obj)) {
      const [key, party] = [str(x['key'], 200), partyId(str(x['party'], 80))];
      if (!key) continue;
      const given = obj(x['cells']);
      const cells = cellsOf(id, given);
      for (const c of t.columns) {
        if (!Object.hasOwn(given, c.id) || (c.book && !(c.id === 'name' && !party))) continue;
        if (c.party && party) {
          const of = { ...(next.parties[party] ?? {}) };
          if (cells[c.id] === undefined) delete of[c.id]; else of[c.id] = cells[c.id]!;
          if (Object.keys(of).length > 0) next.parties[party] = of; else delete next.parties[party];
          continue;
        }
        const of = { ...(fills[key] ?? {}) };
        if (cells[c.id] === undefined) delete of[c.id]; else of[c.id] = cells[c.id]!;
        if (Object.keys(of).length > 0) fills[key] = of; else delete fills[key];
      }
    }
    next.fills[id] = fills;
  }
  if (t.add && Array.isArray(p['added'])) next.rows[id] = p['added'].slice(0, MOST).map((x) => cellsOf(id, x)).filter((x) => Object.keys(x).length > 0);
  next.parties = Object.fromEntries(Object.entries(next.parties).slice(-3000));
  return next;
}

/** 次の年度に引き継ぐ答え。その年度だけの欄と行は落とす。 */
export function carryDetails(d: BkCorpDetails): BkCorpDetails {
  const keep = (id: BkDetailId, cells: BkDetailCells): BkDetailCells => { const t = bkDetailTable(id); return Object.fromEntries(Object.entries(cells).filter(([k]) => t.columns.some((c) => c.id === k && !c.yearly))); };
  const ids = Object.keys(BK_DETAIL_TABLES) as BkDetailId[];
  return {
    parties: structuredClone(d.parties),
    fills: Object.fromEntries(ids.filter((id) => d.fills[id]).map((id) => [id, Object.fromEntries(Object.entries(d.fills[id]!).map(([k, c]) => [k, keep(id, c)] as const).filter(([, c]) => Object.keys(c).length > 0))])),
    rows: Object.fromEntries(ids.filter((id) => bkDetailTable(id).carry && d.rows[id]).map((id) => [id, d.rows[id]!.map((c) => keep(id, c))])),
  };
}

// ---- 控え（PDF）に並べる形 -------------------------------------------------------------------------

/** 内訳明細書を、申告書の欄と同じ表の形にする。 */
export function detailSheets(sheets: BkDetailSheet[]): BkReturnSheet[] {
  const shown = (c: BkDetailColumn, v: string | number | undefined): string | number | null => (v === undefined ? (c.kind === 'yen' ? null : '') : c.kind === 'pick' ? c.options?.[String(v)] ?? String(v) : c.kind === 'number' ? String(v) : v);
  return sheets.filter((s) => s.rows.length > 0).map((s) => {
    const t = bkDetailTable(s.id);
    // 1 つも値の無い列は出さない
    const columns = t.columns.filter((c) => s.rows.some((r) => r.cells[c.id] !== undefined));
    const lead = columns.find((c) => ['name', 'bank', 'item', 'month', 'kind'].includes(c.id)) ?? columns[0]!;
    const rest = columns.filter((c) => c !== lead);
    const sums = rest.filter((c) => c.kind === 'yen');
    return {
      id: `D:${s.id}`, title: `勘定科目内訳明細書 ${t.label}`, split: false, cols: rest.map((c) => c.label),
      rows: [...s.rows.map((r, n) => ({ no: String(n + 1), label: String(shown(lead, r.cells[lead.id]) ?? ''), a: null, b: null, c: null, how: '', cells: rest.map((c) => shown(c, r.cells[c.id])) })),
        ...(sums.length > 0 ? [{ no: '計', label: '', a: null, b: null, c: null, how: '', cells: rest.map((c) => (c.kind === 'yen' ? s.totals[c.id] ?? 0 : '')) }] : [])],
    };
  });
}
