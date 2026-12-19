/**
 * @file 会計の「申告」の法人税（仕様書 第58.19.3節）。帳簿から作った別表と税額を見て、帳簿だけでは分からないことに答え、e-Tax に読み込むファイルと決算書の CSV を作る画面。
 */

import { useEffect, useState, type ReactNode } from 'react';
import {
  BK_CORP_FORMATS, BK_CORP_LIMITS, BK_CORP_SPECIALS, BK_DONATION_KINDS, BK_INDUSTRIES, BK_LEVY_LABELS, BK_NO_LEVIES, BK_SHAREHOLDER_RELATIONS,
  type BkCorpAnswers, type BkCorpFormat, type BkCorpOpening, type BkCorpSpecial, type BkCorpView, type BkDonation, type BkLevies,
} from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { toYen } from './AccountingClosing.js';
import { FileCard, FilerSection, SheetList, YearBar, useReturn } from './AccountingReturnParts.js';
import { api } from './api.js';
import { ExpenseNoteText, yen } from './ExpenseForm.js';

type Draft = BkCorpAnswers;
type Put = (p: Partial<Draft>) => void;
const LEVIES = Object.keys(BK_NO_LEVIES) as (keyof BkLevies)[];
const INTERIM = { national: '法人税', local: '地方法人税', defense: '防衛特別法人税', prefecture: '都道府県民税', city: '市区町村民税', business: '事業税・特別法人事業税' } as const;
const LATE = { additional: '加算税・加算金', overdue: '延滞税', localOverdue: '地方税の延滞金', stamp: '印紙の過怠税' } as const;
const NO_OPENING: BkCorpOpening = { unpaid: BK_NO_LEVIES, refund: BK_NO_LEVIES, incomeTaxRefund: 0, items: [] };
const sum = (l: Record<string, number>) => Object.values(l).reduce((n, x) => n + x, 0);

/** 法人税の申告の画面。 */
export function AccountingCorporate({ changeKey, onTab }: { changeKey: string; onTab: (t: AccountingTab) => void }) {
  const { v, setYear, note, busy, run } = useReturn(api.accounting.corporateReturn, changeKey);
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const write = (format: BkCorpFormat) => void run(async () => { const { name, notes } = await api.accounting.corporateFile(v.to, format); return `「${name}」を作りました。${notes.map((n) => `${n}。`).join('')}`; });
  const t = v.total;
  return (
    <>
      <YearBar v={v} onYear={setYear} due />
      <ExpenseNoteText note={note} />
      {v.changed && <p className="exp-warn small">出した後に、申告書の数字が変わっています。納める額が増えたなら修正申告、減ったなら更正の請求を、税務署に出します。</p>}
      {v.stop && <p className="exp-warn small">{v.stop}</p>}
      {v.stop.startsWith('決算') && <div className="row"><button className="btn ghost small" onClick={() => onTab('closing')}>決算を開く</button></div>}
      {t && (
        <FileCard v={v} title="国に納める税金" sum={t.sum} formats={BK_CORP_FORMATS} first="xtx" blocked={(f) => f === 'xtx' && v.todo.length > 0} busy={busy} write={write} onFiled={(on) => void run(() => api.accounting.fileCorporate(v.to, on))} onTab={onTab}>
          <p className="muted small">法人税 {yen(t.corporate)}　地方法人税 {yen(t.local)}　防衛特別法人税 {yen(t.defense)}</p>
          {v.levies && <p className="muted small">地方税（年の額。eLTAX で別に出します）　{(['prefecture', 'city', 'business'] as const).map((k) => `${BK_LEVY_LABELS[k]} ${yen(v.levies![k])}`).join('　')}</p>}
        </FileCard>
      )}
      <Answers key={v.to} v={v} busy={busy} save={(p) => run(() => api.accounting.answerCorporate(v.to, p))} />
      <FilerSection v={v} busy={busy} run={run} />
      {v.sheets.length > 0 && <SheetList sheets={v.sheets} />}
    </>
  );
}

/** 額の欄（入れている間の字を持ち、離れたら整える）。 */
function Yen({ label, value, onChange, minus }: { label: string; value: number; onChange: (n: number) => void; minus?: boolean }) {
  const shown = value === 0 ? '' : value.toLocaleString('ja-JP');
  const [text, setText] = useState(shown);
  useEffect(() => setText((cur) => ((toYen(cur) ?? 0) === value ? cur : shown)), [value, shown]);
  return <label>{label}<input inputMode={minus ? 'text' : 'numeric'} value={text} placeholder="0" onChange={(e) => { setText(e.target.value); onChange(toYen(e.target.value) ?? 0); }} onBlur={() => setText(shown)} /></label>;
}

const Text = ({ label, value, max, wide, onChange }: { label: string; value: string; max: number; wide?: boolean; onChange: (s: string) => void }) => <label className={wide ? 'exp-wide' : ''}>{label}<input value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} /></label>;
const Day = ({ label, value, onChange }: { label: string; value: string | null; onChange: (s: string) => void }) => <label>{label}<input type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} /></label>;
const Check = ({ label, value, onChange }: { label: string; value: boolean; onChange: (b: boolean) => void }) => <label className="exp-check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
const Pick = ({ label, value, options, blank, onChange }: { label: string; value: string; options: Record<string, string>; blank?: string; onChange: (s: string) => void }) => (
  <label>{label}<select value={value} onChange={(e) => onChange(e.target.value)}>{blank !== undefined && <option value="">{blank}</option>}{Object.entries(options).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => <option key={k} value={k}>{x}</option>)}</select></label>
);

/** 行を足したり外したりする一覧。 */
function Rows<T>({ name, rows, max, blank, onChange, children }: { name: string; rows: T[]; max: number; blank: () => T; onChange: (rows: T[]) => void; children: (row: T, set: (p: Partial<T>) => void) => ReactNode }) {
  return (
    <>
      {rows.map((r, i) => (
        <fieldset key={i} className="bk-options"><legend>{name} {i + 1}</legend>
          <div className="exp-grid">{children(r, (p) => onChange(rows.map((x, k) => (k === i ? { ...x, ...p } : x))))}</div>
          <div className="row"><button type="button" className="link small" aria-label={`${name} ${i + 1} を外す`} onClick={() => onChange(rows.filter((_, k) => k !== i))}>外す</button></div>
        </fieldset>
      ))}
      {rows.length < max && <div className="row"><button type="button" className="btn ghost small" onClick={() => onChange([...rows, blank()])}>{name}を足す</button></div>}
    </>
  );
}

interface Group { id: string; title: string; state: string; keys: (keyof Draft)[]; body: (d: Draft, put: Put) => ReactNode; start?: Partial<Draft> }

/** 帳簿だけでは分からないことの答え。まとまりごとに開いて保存する。 */
function Answers({ v, busy, save }: { v: BkCorpView; busy: boolean; save: (p: Partial<Draft>) => Promise<boolean> }) {
  const [open, setOpen] = useState<string | null>(null);
  const groups = groupsOf(v);
  return (
    <section className="exp-month">
      <h3>確かめること</h3>
      <ul className="exp-list">
        {groups.map((g) => (
          <li key={g.id} className="exp-item">
            <button className="bk-step" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}><span className="exp-name">{g.title}</span><span className="bk-state">{g.state}</span></button>
            {open === g.id && <GroupForm g={g} answers={v.answers} busy={busy} onSave={async (p) => { if (await save(p)) setOpen(null); }} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 1 つのまとまりの下書きと保存。 */
function GroupForm({ g, answers, busy, onSave }: { g: Group; answers: Draft; busy: boolean; onSave: (p: Partial<Draft>) => Promise<void> }) {
  const [d, setD] = useState<Draft>(() => ({ ...answers, ...g.start }));
  return (
    <form className="bk-detail exp-outside" onSubmit={(e) => { e.preventDefault(); void onSave(Object.fromEntries(g.keys.map((k) => [k, d[k]]))); }}>
      {g.body(d, (p) => setD((cur) => ({ ...cur, ...p })))}
      <div className="row"><button className="btn small" disabled={busy}>保存</button></div>
    </form>
  );
}

/** 答えのまとまり。帳簿から要らないと分かるものは出さない。 */
function groupsOf(v: BkCorpView): Group[] {
  const { answers: a, books } = v;
  const asks = (word: string) => v.todo.some((x) => x.includes(word));
  const list: (Group | false)[] = [
    {
      id: 'basic', title: '会社と決算', state: a.blue === null || !a.business || !a.industry || !a.representativeAddress || !a.decidedOn || (v.customLocal && a.prefecture === null) ? 'まだ' : a.business,
      keys: ['blue', 'business', 'industry', 'representativeAddress', 'decidedOn', 'foundedOn', 'dividend', 'extended', 'tokyo', 'prefecture'],
      body: (d, put) => (
        <>
          <div className="exp-grid">
            <Pick label="青色申告の承認" value={d.blue === null ? '' : String(d.blue)} options={{ true: '受けている', false: '受けていない' }} blank="選んでください" onChange={(s) => put({ blue: s === '' ? null : s === 'true' })} />
            <Text label="事業種目" value={d.business} max={20} onChange={(business) => put({ business })} />
            <Pick label="業種" value={d.industry} options={BK_INDUSTRIES} blank="選んでください" onChange={(industry) => put({ industry })} />
            <Day label="決算を確定した日（株主総会の日）" value={d.decidedOn} onChange={(s) => put({ decidedOn: s || null })} />
            {v.founded && <Day label="設立の日" value={d.foundedOn} onChange={(s) => put({ foundedOn: s || null })} />}
            <Yen label="この決算で決めた配当（円）" value={d.dividend} onChange={(dividend) => put({ dividend })} />
            {v.customLocal && <Yen label="住民税のうち、都道府県の分（円）" value={d.prefecture ?? 0} onChange={(prefecture) => put({ prefecture })} />}
            <Text label="代表者の住所" value={d.representativeAddress} max={60} wide onChange={(representativeAddress) => put({ representativeAddress })} />
          </div>
          <Check label="申告の期限を 1 か月延ばす届出を出してある" value={d.extended} onChange={(extended) => put({ extended })} />
          <Check label="東京 23 区だけの会社" value={d.tokyo} onChange={(tokyo) => put({ tokyo })} />
        </>
      ),
    },
    {
      id: 'specials', title: '当てはまるもの', state: a.specials.length > 0 ? `${a.specials.length} つ` : a.checked ? 'どれも無い' : 'まだ', keys: ['specials', 'checked'],
      body: (d, put) => (
        <>
          {(Object.entries(BK_CORP_SPECIALS) as [BkCorpSpecial, string][]).map(([k, label]) => <Check key={k} label={label} value={d.specials.includes(k)} onChange={(yes) => put({ specials: yes ? [...d.specials, k] : d.specials.filter((x) => x !== k), ...(yes ? { checked: false } : {}) })} />)}
          <Check label="どれも無い" value={d.checked} onChange={(checked) => put(checked ? { checked, specials: [] } : { checked })} />
        </>
      ),
    },
    {
      id: 'shareholders', title: '株主', state: v.todo.some((x) => x.startsWith('株主')) || a.shareholders.length === 0 ? 'まだ' : `${a.shareholders.length} 人`, keys: ['totalShares', 'shareholders'],
      body: (d, put) => (
        <>
          <div className="exp-grid"><Yen label="発行済みの株数" value={d.totalShares ?? 0} onChange={(totalShares) => put({ totalShares })} /></div>
          <Rows name="株主" rows={d.shareholders} max={BK_CORP_LIMITS.shareholders} blank={() => ({ name: '', address: '', group: 1, relation: d.shareholders.length === 0 ? '01' : '90', shares: 0, company: false })} onChange={(shareholders) => put({ shareholders })}>
            {(r, set) => (
              <>
                <Text label="名前" value={r.name} max={30} onChange={(name) => set({ name })} />
                <Yen label="株数" value={r.shares} onChange={(shares) => set({ shares })} />
                <Pick label="続き柄" value={r.relation} options={BK_SHAREHOLDER_RELATIONS} onChange={(relation) => set({ relation })} />
                <label>グループ（家族は同じ番号）<input type="number" min={1} max={99} value={r.group} onChange={(e) => set({ group: Number(e.target.value) || 1 })} /></label>
                <Text label="住所" value={r.address} max={60} wide onChange={(address) => set({ address })} />
                <Check label="法人の株主" value={r.company} onChange={(company) => set({ company })} />
              </>
            )}
          </Rows>
        </>
      ),
    },
    {
      id: 'opening', title: '前の年度から続く税金', state: a.opening === null ? 'まだ' : v.carried ? '前の年度の申告から' : sum(a.opening.unpaid as never) + sum(a.opening.refund as never) === 0 ? '無い' : yen(sum(a.opening.unpaid as never) - sum(a.opening.refund as never)),
      keys: ['opening'], start: { opening: a.opening ?? NO_OPENING }, body: (d, put) => <Opening o={d.opening ?? NO_OPENING} set={(p) => put({ opening: { ...(d.opening ?? NO_OPENING), ...p } })} />,
    },
    books.interim > 0 && {
      id: 'interim', title: `中間に納めた ${yen(books.interim)}の内訳`, state: asks('中間に納めた額の内訳') ? 'まだ' : '入れました', keys: ['interim'], start: { interim: a.interim ?? { national: 0, local: 0, defense: 0, prefecture: 0, city: 0, business: 0 } },
      body: (d, put) => { const i = d.interim!; return <><div className="exp-grid">{(Object.entries(INTERIM) as [keyof typeof INTERIM, string][]).map(([k, label]) => <Yen key={k} label={`${label}（円）`} value={i[k]} onChange={(n) => put({ interim: { ...i, [k]: n } })} />)}</div><p className="small">合計 {yen(sum({ ...i }))}</p></>; },
    },
    {
      id: 'withheld', title: '利息から引かれた所得税', state: a.withheld.tax > 0 ? yen(a.withheld.tax) : books.interest > 0 ? 'まだ' : '無い', keys: ['withheld'],
      body: (d, put) => <div className="exp-grid"><Yen label="引かれる前の利息（円）" value={d.withheld.income} onChange={(income) => put({ withheld: { ...d.withheld, income } })} /><Yen label="引かれた所得税（円）" value={d.withheld.tax} onChange={(tax) => put({ withheld: { ...d.withheld, tax } })} /></div>,
    },
    {
      id: 'donations', title: '寄附', state: a.donations.length === 0 ? '無い' : asks('寄附') ? '空いているところがあります' : `${a.donations.length} 件`, keys: ['donations'],
      body: (d, put) => (
        <Rows name="寄附" rows={d.donations} max={BK_CORP_LIMITS.donations} blank={(): BkDonation => ({ on: `${v.to}-01`, to: '', address: '', purpose: '', kind: 'other', amount: 0 })} onChange={(donations) => put({ donations })}>
          {(r, set) => (
            <>
              <Day label="日" value={r.on} onChange={(on) => set({ on })} />
              <Text label="寄附した先" value={r.to} max={30} onChange={(to) => set({ to })} />
              <Yen label="額（円）" value={r.amount} onChange={(amount) => set({ amount })} />
              <Pick label="区分" value={r.kind} options={BK_DONATION_KINDS} onChange={(kind) => set({ kind: kind as BkDonation['kind'] })} />
              {r.kind !== 'other' && <><Text label="使い道" value={r.purpose} max={30} onChange={(purpose) => set({ purpose })} /><Text label="所在地" value={r.address} max={60} wide onChange={(address) => set({ address })} /></>}
            </>
          )}
        </Rows>
      ),
    },
    {
      id: 'losses', title: '繰り越した欠損金', state: a.losses.length > 0 ? yen(a.losses.reduce((n, x) => n + x.amount, 0)) : books.carriedLoss > 0 ? 'まだ' : '無い', keys: ['losses'],
      body: (d, put) => (
        <Rows name="年度" rows={d.losses} max={BK_CORP_LIMITS.losses} blank={() => ({ from: '', to: '', amount: 0 })} onChange={(losses) => put({ losses })}>
          {(r, set) => <><Day label="始まり" value={r.from} onChange={(from) => set({ from })} /><Day label="終わり" value={r.to} onChange={(to) => set({ to })} /><Yen label="残っている欠損金（円）" value={r.amount} onChange={(amount) => set({ amount })} /></>}
        </Rows>
      ),
    },
    (books.fines > 0 || sum({ ...a.late }) > 0) && {
      id: 'late', title: `罰金・延滞税など ${yen(books.fines)}の内訳`, state: sum({ ...a.late }) > 0 ? yen(sum({ ...a.late })) : 'すべて罰金として計算', keys: ['late'],
      body: (d, put) => <div className="exp-grid">{(Object.entries(LATE) as [keyof typeof LATE, string][]).map(([k, label]) => <Yen key={k} label={`${label}（円）`} value={d.late[k]} onChange={(n) => put({ late: { ...d.late, [k]: n } })} />)}</div>,
    },
    {
      id: 'adjustments', title: 'ほかの足し引き', state: a.adjustments.length > 0 ? `${a.adjustments.length} 件` : '無い', keys: ['adjustments'],
      body: (d, put) => (
        <Rows name="足し引き" rows={d.adjustments} max={BK_CORP_LIMITS.adjustments} blank={() => ({ label: '', amount: 0, sign: 'add' as const, keep: false })} onChange={(adjustments) => put({ adjustments })}>
          {(r, set) => (
            <>
              <Text label="内容" value={r.label} max={20} onChange={(label) => set({ label })} />
              <Yen label="額（円）" value={r.amount} onChange={(amount) => set({ amount })} />
              <Pick label="所得に" value={r.sign} options={{ add: '足す', sub: '引く' }} onChange={(s) => set({ sign: s === 'sub' ? 'sub' : 'add' })} />
              <Check label="次の年度から後に戻る差" value={r.keep} onChange={(keep) => set({ keep })} />
            </>
          )}
        </Rows>
      ),
    },
  ];
  return list.filter((x): x is Group => !!x);
}

/** 前の年度の別表五(一)と五(二)の、終わりの額。 */
function Opening({ o, set }: { o: BkCorpOpening; set: (p: Partial<BkCorpOpening>) => void }) {
  const part = (k: 'unpaid' | 'refund', title: string) => (
    <fieldset className="bk-options"><legend>{title}</legend><div className="exp-grid">{LEVIES.map((l) => <Yen key={l} label={`${BK_LEVY_LABELS[l]}（円）`} value={o[k][l]} onChange={(n) => set({ [k]: { ...o[k], [l]: n } })} />)}</div></fieldset>
  );
  return (
    <>
      {part('unpaid', '前の年度の分で、年度の始めにまだ納めていなかった税金')}
      {part('refund', '前の年度の分で、戻ることになっていた税金')}
      <div className="exp-grid"><Yen label="戻ることになっていた所得税（円）" value={o.incomeTaxRefund} onChange={(incomeTaxRefund) => set({ incomeTaxRefund })} /></div>
      <Rows name="帳簿と税務の差" rows={o.items} max={BK_CORP_LIMITS.items} blank={() => ({ label: '', amount: 0 })} onChange={(items) => set({ items })}>
        {(r, put) => <><Text label="区分（前の年度の別表五(一)のとおり）" value={r.label} max={20} onChange={(label) => put({ label })} /><Yen label="差引翌期首（円。△はマイナス）" value={r.amount} minus onChange={(amount) => put({ amount })} /></>}
      </Rows>
    </>
  );
}
