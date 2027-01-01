/**
 * @file 個人事業会計の「確定申告」（仕様書 第61.11節・第61.13節）。暮らしの言葉の質問に答えて、所得税の第一表・第二表と、e-Tax に読み込むファイル・控えの PDF・CSV を作る画面。
 *
 * 見られるのは事業主本人と、本人が許した人だけ。帳簿から分かることは聞かず、前の年の答えは引き継ぐ（額だけは毎年聞く）。
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  BK_INCOME_BILLS, BK_INCOME_CREDITS, BK_INCOME_DISABILITY, BK_INCOME_EFFORTS, BK_INCOME_FORMATS, BK_INCOME_GIFTS, BK_INCOME_GIFT_WAYS, BK_INCOME_LIFE, BK_INCOME_LIMITS, BK_INCOME_QUAKE, BK_INCOME_SMALL, BK_INCOME_SPECIALS, BK_INCOME_WIDOW, bkMedicalTotals,
  type BkIncomeAnswers, type BkIncomeBill, type BkIncomeBillKind, type BkIncomeClosed, type BkIncomeCredit, type BkIncomeDisability, type BkIncomeFormat, type BkIncomeGiftKind, type BkIncomeGift, type BkIncomeGiftWay, type BkIncomeLine, type BkIncomeLoss, type BkIncomePolicy, type BkIncomeRead, type BkIncomeRelative, type BkPriorRead, type BkPriorUndo, type BkIncomeSmall, type BkIncomeSmallKind, type BkIncomeSlip, type BkIncomeSpecial, type BkIncomeView,
} from '@m2office/shared';
import type { AccountingTab } from './Accounting.js';
import { toYen } from './AccountingClosing.js';
import { AccountingDeadlines } from './AccountingDeadlines.js';
import { Housing } from './AccountingHousing.js';
import { Check, Day, FileCard, FilePick, FilerSection, MyNumberSave, PRIOR_FILES, Pick, ReadResult, Rows, SheetList, Text, Yen, dayText, readPriorFiles, readReturn, useReturn, type PriorResult, type UnsavedReturn } from './AccountingReturnParts.js';
import { api, describeError } from './api.js';
import { ExpenseNoteText, today, yen } from './ExpenseForm.js';

type Draft = BkIncomeAnswers;
type Put = (p: Partial<Draft>) => void;
const total = (l: readonly (number | null)[]) => l.reduce<number>((n, x) => n + (x ?? 0), 0);

/** 確定申告の画面。 */
export function AccountingIncome({ changeKey, onTab }: { changeKey: string; onTab?: ((t: AccountingTab) => void) | undefined }) {
  const [closed, setClosed] = useState<BkIncomeClosed | null>(null);
  const fetch = useCallback(async (to?: string) => {
    const r = await api.accounting.income(to?.slice(0, 4));
    if ('return' in r) { setClosed(null); return r; }
    setClosed(r.closed);
    throw new Error('確定申告の中身を見られるのは、事業主本人と、本人が許した人だけです');
  }, []);
  const { v, setYear, note, busy, run } = useReturn(fetch, changeKey);
  /** 番号を打つ前の、e-Tax のデータ。答えや年を変えたら捨てる */
  const [file, setFile] = useState<UnsavedReturn | null>(null);
  if (closed?.state === 'unset') return <OwnerForm c={closed} busy={busy} onSet={(id) => void run(async () => { await api.accounting.setIncomeOwner(id); })} />;
  if (closed || !v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const t = v.total;
  const { filed } = v.answers;
  const late = !v.stop && !filed && today() > v.due;
  return (
    <>
      <AccountingDeadlines changeKey={`${changeKey}|${filed?.on ?? ''}|${v.answers.openedOn ?? ''}`} onTab={onTab} />
      <div className="row wrap exp-bar">
        <label>年<select value={v.to} onChange={(e) => { setFile(null); setYear(e.target.value); }}>{v.years.map((y) => <option key={y} value={y}>{Number(y.slice(0, 4))} 年</option>)}</select></label>
        <span className={late ? 'exp-warn small' : 'muted small'}>{filed ? `${dayText(filed.on)}に出しました` : `期限は ${dayText(v.due)}${late ? ' でした。早めに出してください' : ''}`}</span>
      </div>
      <ExpenseNoteText note={note} />
      {v.changed && <p className="exp-warn small">出した後に、申告書の数字が変わっています。納める額が増えたなら修正申告、減ったなら更正の請求を、税務署に出します。</p>}
      {v.stop && <p className="exp-warn small">{v.stop}</p>}
      {t && (
        <FileCard v={v} title="所得税の確定申告" sum={t.sum} formats={BK_INCOME_FORMATS} first="xtx" blocked={(f) => f === 'xtx' && v.todo.length > 0} busy={busy} filedLabel="出した日" onTab={onTab} onFiled={(on) => void run(() => api.accounting.fileIncome(v.year, on))}
          write={(f: BkIncomeFormat) => void run(async () => { if (f === 'xtx') { setFile(await readReturn(api.accounting.incomeData(v.year))); return; } setFile(null); const { name, notes } = await api.accounting.incomeFile(v.year, f); return `「${name}」を作りました。${notes.map((n) => `${n}。`).join('')}`; })}>
          <p className="muted small">1 年の税金 {yen(t.tax)}　引かれた源泉所得税 {yen(t.withheld)}{t.prepaid > 0 ? `　予定納税 ${yen(t.prepaid)}` : ''}{t.sum > 0 && v.transferOn ? `　振替納税なら ${dayText(v.transferOn)}に引き落とし` : ''}</p>
        </FileCard>
      )}
      {file && <MyNumberSave file={file} onCancel={() => setFile(null)} />}
      <Answers key={v.to} v={v} busy={busy} save={(p) => { setFile(null); return run(() => api.accounting.answerIncome(v.year, p)); }} read={(fn) => { setFile(null); return run(fn); }} />
      <FilerSection v={v} busy={busy} run={(fn) => { setFile(null); return run(fn); }} sole save={api.accounting.saveIncomeFiler} />
      {v.sheets.length > 0 && <SheetList sheets={v.sheets} />}
      {v.owner.mine && <Allowed key={v.allowed.join()} v={v} busy={busy} onSave={(ids) => void run(async () => { await api.accounting.allowIncome(ids); return '保存しました。'; })} onOwner={(id) => void run(async () => { await api.accounting.setIncomeOwner(id); })} />}
    </>
  );
}

/** 事業主を決める欄（会社の管理者だけ）。 */
function OwnerForm({ c, busy, onSet }: { c: BkIncomeClosed; busy: boolean; onSet: (id: string) => void }) {
  const [id, setId] = useState(c.me);
  if (!c.canSet) return <p className="muted">会社の管理者が事業主を決めると、事業主の画面に出ます。</p>;
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); onSet(id); }}>
      <h3>確定申告をする事業主</h3>
      <div className="row wrap exp-bar"><Pick label="事業主" value={id} options={Object.fromEntries(c.users.map((u) => [u.id, u.name]))} asIs onChange={setId} /><button className="btn small" disabled={busy}>決める</button></div>
      <p className="small">家族や控除の答えは、事業主本人と、本人が許した人だけが見られます。決めた後に変えられるのは、本人だけです。</p>
    </form>
  );
}

/** この画面を見せる人と、事業主の交代（事業主本人だけ）。 */
function Allowed({ v, busy, onSave, onOwner }: { v: BkIncomeView; busy: boolean; onSave: (ids: string[]) => void; onOwner: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState(v.allowed);
  const [next, setNext] = useState('');
  if (v.users.length === 0) return null;
  return (
    <section className="exp-month">
      <div className="row wrap exp-bar"><h3>この画面を見られる人</h3><span className="grow" />{!open && <button className="btn ghost small" onClick={() => setOpen(true)}>変える</button>}</div>
      {!open ? <p className="small">{[v.owner.name, ...v.users.filter((u) => v.allowed.includes(u.id)).map((u) => u.name)].join('・')}</p> : (
        <div className="card exp-form">
          {v.users.map((u) => <Check key={u.id} label={u.name} value={ids.includes(u.id)} onChange={(yes) => setIds(yes ? [...ids, u.id] : ids.filter((x) => x !== u.id))} />)}
          <div className="row"><button className="btn small" disabled={busy} onClick={() => onSave(ids)}>保存</button><button className="btn ghost small" onClick={() => { setIds(v.allowed); setNext(''); setOpen(false); }}>キャンセル</button></div>
          <div className="row wrap exp-bar"><Pick label="事業主を替える" value={next} options={Object.fromEntries(v.users.map((u) => [u.id, u.name]))} blank="替えない" asIs onChange={setNext} /></div>
          {next && <><p className="exp-warn small">替えると、あなたはこの画面を見られなくなります。あなたの答えは、新しい事業主には見えません。</p><div className="row"><button className="btn danger small" disabled={busy} onClick={() => onOwner(next)}>{v.users.find((u) => u.id === next)?.name}さんに替える</button></div></>}
        </div>
      )}
    </section>
  );
}

interface Group { id: string; title: string; state: string; keys: (keyof Draft)[]; body: (d: Draft, put: Put) => ReactNode; start?: Partial<Draft>; /** 見るだけで、ここでは変えられない */ fixed?: boolean }

/** 帳簿だけでは分からないことの答え。まとまりごとに開いて保存する。 */
function Answers({ v, busy, save, read }: { v: BkIncomeView; busy: boolean; save: (p: Partial<Draft>) => Promise<boolean>; read: (fn: () => Promise<{ return: BkIncomeView } | void>) => Promise<boolean> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [at, setAt] = useState('');
  /** 読み取りの結果と、元に戻すための、読み込む前の答え */
  const [got, setGot] = useState<(BkIncomeRead & { before: Partial<Draft> }) | null>(null);
  const [prior, setPrior] = useState<PriorResult | null>(null);
  const load = (files: File[]) => {
    setOpen(null);
    setGot(null);
    setPrior(null);
    const all: BkIncomeRead = { done: [], check: [], skipped: [] };
    const before = Object.fromEntries(READ_KEYS.map((k) => [k, v.answers[k]]));
    void read(async () => {
      let last: { return: BkIncomeView } | undefined;
      // 答えを 1 つずつ書き足すので、順に読む
      for (const [i, f] of files.entries()) {
        setAt(files.length > 1 ? `${i + 1} / ${files.length} を読み取っています…` : '読み取っています…');
        try {
          const r = await api.accounting.readIncomeProof(v.year, f);
          last = r;
          for (const k of ['done', 'check', 'skipped'] as const) all[k].push(...r.read[k]);
        } catch (e) { all.skipped.push(`${f.name}: ${describeError(e, '読めませんでした')}`); }
      }
      setGot({ ...all, before });
      return last;
    }).finally(() => setAt(''));
  };
  const loadPrior = (files: File[]) => {
    setOpen(null);
    setGot(null);
    setPrior(null);
    void read(async () => {
      let last: { return: BkIncomeView } | undefined;
      const r = await readPriorFiles(files, async (f) => { last = await api.accounting.readPriorReturn(v.year, f); return last as { return: BkIncomeView; read: BkPriorRead }; }, setAt);
      setPrior(r);
      return last;
    }).finally(() => setAt(''));
  };
  const undoPrior = (undo: BkPriorUndo[]) => void read(async () => {
    let last: { return: BkIncomeView; kept: string[] } | undefined;
    const kept: string[] = [];
    for (const u of undo) { last = await api.accounting.undoPriorReturn(v.year, u); kept.push(...last.kept); }
    setPrior(kept.length > 0 ? { done: [], check: [], skipped: kept, undo: [] } : null);
    return last;
  });
  return (
    <section className="exp-month">
      <div className="row wrap exp-bar"><h3>あなたのこと</h3><span className="grow" />
        {!v.losses.filed && <FilePick label={prior === null && at && !got ? at : '前の年の申告書を読み込む'} accept={PRIOR_FILES} multiple busy={busy} onFiles={loadPrior} />}
        <FilePick label={at || '源泉徴収票・証明書を読み込む'} accept="image/jpeg,image/png,image/webp,application/pdf" multiple busy={busy} onFiles={load} /></div>
      {prior && <ReadResult got={prior} busy={busy} onUndo={prior.undo.length > 0 ? () => undoPrior(prior.undo) : undefined} onClose={() => setPrior(null)} />}
      {got && <ReadResult got={got} busy={busy} onUndo={got.done.length === 0 || Object.keys(got.before).length === 0 ? undefined : () => void save(got.before).then((ok) => { if (ok) { setGot(null); setOpen(null); } })} onClose={() => setGot(null)} />}
      <ul className="exp-list">
        {groupsOf(v).map((g) => (
          <li key={g.id} className="exp-item">
            <button className="bk-step" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}><span className="exp-name">{g.title}</span><span className="bk-state">{g.state}</span></button>
            {open === g.id && <GroupForm g={g} answers={v.answers} busy={busy} onSave={async (p) => { if (await save(p)) { setOpen(null); setGot((cur) => (cur ? { ...cur, before: {} } : null)); setPrior((cur) => (cur ? { ...cur, undo: [] } : null)); } }} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 読み取りで変わる答え。元に戻すときに使う。 */
const READ_KEYS = ['slips', 'payers', 'social', 'small', 'life', 'earthquake', 'gifts', 'spouse', 'relatives', 'housing', 'specials', 'checked'] as const satisfies readonly (keyof Draft)[];

/** 1 つのまとまりの下書きと保存。 */
function GroupForm({ g, answers, busy, onSave }: { g: Group; answers: Draft; busy: boolean; onSave: (p: Partial<Draft>) => Promise<void> }) {
  const [d, setD] = useState<Draft>(() => ({ ...answers, ...g.start }));
  return (
    <form className="bk-detail exp-outside" onSubmit={(e) => { e.preventDefault(); void onSave(Object.fromEntries(g.keys.map((k) => [k, d[k]]))); }}>
      {g.body(d, (p) => setD((cur) => ({ ...cur, ...p })))}
      {!g.fixed && <div className="row"><button className="btn small" disabled={busy}>保存</button></div>}
    </form>
  );
}

/** 額の欄。まだ答えていない（空）のと、0 円を分ける。 */
function Amount({ label, value, blank, onChange }: { label: string; value: number | null; blank?: string; onChange: (n: number | null) => void }) {
  const shown = value === null ? '' : value.toLocaleString('ja-JP');
  const [text, setText] = useState(shown);
  useEffect(() => setText((cur) => (toYen(cur) === value ? cur : shown)), [value, shown]);
  return <label>{label}<input inputMode="numeric" value={text} placeholder={blank ?? '無ければ 0'} onChange={(e) => { setText(e.target.value); onChange(e.target.value.trim() === '' ? null : toYen(e.target.value)); }} onBlur={() => setText(shown)} /></label>;
}

const BLANK_PERSON: BkIncomeRelative = { name: '', relation: '', birthDate: null, pay: null, pension: 0, other: 0, disability: 'none', cohabiting: true, address: '' };

/** 家族 1 人の欄。 */
const Person = ({ p, set, spouse }: { p: BkIncomeRelative; set: (x: Partial<BkIncomeRelative>) => void; spouse?: boolean }) => (
  <>
    <Text label="名前" value={p.name} max={30} onChange={(name) => set({ name })} />
    {!spouse && <Text label="続柄（子・母など）" value={p.relation} max={10} onChange={(relation) => set({ relation })} />}
    <Day label="生年月日" value={p.birthDate} onChange={(s) => set({ birthDate: s || null })} />
    <Amount label="給与の年収（円）" value={p.pay} onChange={(pay) => set({ pay })} />
    <Yen label="年金の年額（円）" value={p.pension} onChange={(pension) => set({ pension })} />
    <Yen label="そのほかのもうけ（円）" value={p.other} onChange={(other) => set({ other })} />
    <Pick label="障害" value={p.disability} options={BK_INCOME_DISABILITY} asIs onChange={(s) => set({ disability: s as BkIncomeDisability })} />
    <Check label="一緒に住んでいる" value={p.cohabiting} onChange={(cohabiting) => set({ cohabiting })} />
    {!p.cohabiting && <Text label="住所" value={p.address} max={60} wide onChange={(address) => set({ address })} />}
  </>
);

/** 払った保険料や掛金の一覧。 */
const Paid = ({ name, hint, rows, onChange }: { name: string; hint: string; rows: BkIncomeLine[]; onChange: (l: BkIncomeLine[]) => void }) => (
  <Rows name={name} rows={rows} max={BK_INCOME_LIMITS.lines} blank={() => ({ label: rows.length === 0 ? hint : '', amount: null })} onChange={onChange}>
    {(r, set) => <><Text label="種類" value={r.label} max={20} onChange={(label) => set({ label })} /><Amount label="この年に払った額（円）" value={r.amount} blank="" onChange={(amount) => set({ amount })} /></>}
  </Rows>
);

/** 保険の証明書の一覧。証明書 1 枚を 1 行にする。 */
function Policies<K extends string>({ name, kinds, first, rows, onChange }: { name: string; kinds: Record<K, string>; first: K; rows: BkIncomePolicy<K>[]; onChange: (l: BkIncomePolicy<K>[]) => void }) {
  return (
    <Rows name={name} rows={rows} max={BK_INCOME_LIMITS.policies} blank={(): BkIncomePolicy<K> => ({ kind: first, company: '', amount: null })} onChange={onChange}>
      {(r, set) => <><Pick label="種類" value={r.kind} options={kinds} asIs onChange={(s) => set({ kind: s as K } as Partial<BkIncomePolicy<K>>)} /><Text label="保険会社" value={r.company} max={30} onChange={(company) => set({ company } as Partial<BkIncomePolicy<K>>)} /><Amount label="この年に払った額（円）" value={r.amount} blank="" onChange={(amount) => set({ amount } as Partial<BkIncomePolicy<K>>)} /></>}
    </Rows>
  );
}

/** 医療費の欄。控除の種類によって、聞くことが変わる。 */
function Medical({ m, set }: { m: Draft['medical']; set: (p: Partial<Draft['medical']>) => void }) {
  const self = m.kind === 'self';
  const notice = (p: Partial<Draft['medical']['notice']>) => set({ notice: { ...m.notice, ...p } });
  return (
    <>
      <div className="exp-grid">
        <Pick label="受ける控除" value={m.kind} options={{ none: '使わない', medical: '医療費控除', self: 'セルフメディケーション税制（薬局の薬）' }} asIs onChange={(s) => set({ kind: s as Draft['medical']['kind'] })} />
        {self && <Pick label="この年に受けた、健康のための取組" value={m.effort ?? ''} options={BK_INCOME_EFFORTS} blank="選んでください" asIs onChange={(s) => set({ effort: (s || null) as Draft['medical']['effort'] })} />}
        {self && <Text label="その書類を出したところ（病院・市区町村・勤務先など）" value={m.effortBy} max={30} wide onChange={(effortBy) => set({ effortBy })} />}
      </div>
      {m.kind === 'medical' && (
        <fieldset className="bk-options"><legend>健康保険の「医療費のお知らせ」の合計</legend><div className="exp-grid">
          <Yen label="自己負担額（円）" value={m.notice.listed} onChange={(listed) => notice({ listed })} />
          <Yen label="そのうち、この年に払った額（円）" value={m.notice.paid} onChange={(paid) => notice({ paid })} />
          <Yen label="保険金などで戻った額（円）" value={m.notice.covered} onChange={(covered) => notice({ covered })} />
        </div></fieldset>
      )}
      {m.kind !== 'none' && (
        <Rows name={self ? '買った医薬品' : 'お知らせに無い医療費'} rows={m.bills} max={BK_INCOME_LIMITS.bills} blank={(): BkIncomeBill => ({ person: m.bills.at(-1)?.person ?? '', payee: m.bills.at(-1)?.payee ?? '', kind: self ? 'drug' : 'care', item: '', paid: 0, covered: 0 })} onChange={(bills) => set({ bills })}>
          {(r, put) => (
            <>
              {!self && <Text label="受けた人" value={r.person} max={30} onChange={(person) => put({ person })} />}
              <Text label={self ? '買った店' : '病院・薬局など'} value={r.payee} max={40} onChange={(payee) => put({ payee })} />
              {self ? <Text label="医薬品の名前" value={r.item} max={100} onChange={(item) => put({ item })} /> : <Pick label="種類" value={r.kind} options={BK_INCOME_BILLS} asIs onChange={(s) => put({ kind: s as BkIncomeBillKind })} />}
              <Yen label="払った額（円）" value={r.paid} onChange={(paid) => put({ paid })} />
              <Yen label="保険金などで戻った額（円）" value={r.covered} onChange={(covered) => put({ covered })} />
            </>
          )}
        </Rows>
      )}
    </>
  );
}

/** 答えのまとまり。帳簿から要らないと分かるものは出さない。 */
function groupsOf(v: BkIncomeView): Group[] {
  const { answers: a, books } = v;
  const asks = (word: string) => v.todo.some((x) => x.includes(word));
  const family = [...(a.spouse ? [a.spouse] : []), ...a.relatives];
  const insured = total([...a.social, ...a.small, ...a.life, ...a.earthquake].map((l) => l.amount));
  const spent = bkMedicalTotals(a.medical);
  const list: (Group | false)[] = [
    {
      id: 'self', title: 'あなた', state: a.birthDate && !asks('寡婦になったわけ') ? dayText(a.birthDate) : 'まだ', keys: ['birthDate', 'job', 'shop', 'disability', 'widow', 'widowBy', 'student'],
      body: (d, put) => (
        <>
          <div className="exp-grid">
            <Day label="生年月日" value={d.birthDate} onChange={(s) => put({ birthDate: s || null })} />
            <Text label="職業" value={d.job} max={20} onChange={(job) => put({ job })} />
            <Text label="屋号" value={d.shop} max={30} onChange={(shop) => put({ shop })} />
            <Pick label="障害" value={d.disability} options={BK_INCOME_DISABILITY} asIs onChange={(s) => put({ disability: s as BkIncomeDisability })} />
            <Pick label="ひとり親・寡婦" value={d.widow} options={{ none: 'どちらでもない', 'single-parent': 'ひとり親（子を養っている）', widow: '寡婦' }} asIs onChange={(s) => put({ widow: s as Draft['widow'], ...(s === 'widow' ? {} : { widowBy: null }) })} />
            {d.widow === 'widow' && <Pick label="寡婦になったわけ" value={d.widowBy ?? ''} options={BK_INCOME_WIDOW} blank="選んでください" asIs onChange={(s) => put({ widowBy: (s || null) as Draft['widowBy'] })} />}
          </div>
          <Check label="働きながら学校に通っている（勤労学生）" value={d.student} onChange={(student) => put({ student })} />
        </>
      ),
    },
    {
      id: 'specials', title: '当てはまるもの', state: a.specials.length > 0 ? `${a.specials.length} つ` : a.checked ? 'どれも無い' : 'まだ', keys: ['specials', 'checked'],
      body: (d, put) => (
        <>
          {(Object.entries(BK_INCOME_SPECIALS) as [BkIncomeSpecial, string][]).map(([k, label]) => <Check key={k} label={label} value={d.specials.includes(k)} onChange={(yes) => put({ specials: yes ? [...d.specials, k] : d.specials.filter((x) => x !== k), ...(yes ? { checked: false } : {}) })} />)}
          <Check label="どれも無い" value={d.checked} onChange={(checked) => put(checked ? { checked, specials: [] } : { checked })} />
        </>
      ),
    },
    {
      id: 'family', title: '家族', state: family.some((p) => asks(p.name ? `${p.name}さん` : 'ご家族')) ? 'まだ' : family.length > 0 ? `${family.length} 人` : 'いない', keys: ['spouse', 'relatives'],
      body: (d, put) => (
        <>
          <Check label="配偶者がいる" value={!!d.spouse} onChange={(yes) => put({ spouse: yes ? BLANK_PERSON : null })} />
          {d.spouse && <fieldset className="bk-options"><legend>配偶者</legend><div className="exp-grid"><Person p={d.spouse} spouse set={(p) => put({ spouse: { ...d.spouse!, ...p } })} /></div></fieldset>}
          <Rows name="養っている家族" rows={d.relatives} max={BK_INCOME_LIMITS.family} blank={() => BLANK_PERSON} onChange={(relatives) => put({ relatives })}>{(r, set) => <Person p={r} set={set} />}</Rows>
        </>
      ),
    },
    {
      id: 'slips', title: '給与・年金の源泉徴収票', state: asks('源泉徴収票の') ? 'まだ' : a.slips.length > 0 ? `${a.slips.length} 枚` : '無い', keys: ['slips'],
      body: (d, put) => (
        <Rows name="源泉徴収票" rows={d.slips} max={BK_INCOME_LIMITS.slips} blank={(): BkIncomeSlip => ({ kind: 'salary', payer: '', address: '', pay: 0, tax: 0, social: 0, life: 0, earthquake: 0, housing: 0, housingOn: null })} onChange={(slips) => put({ slips })}>
          {(r, set) => (
            <>
              <Pick label="種類" value={r.kind} options={{ salary: '給与', pension: '公的年金' }} asIs onChange={(s) => set({ kind: s === 'pension' ? 'pension' : 'salary' })} />
              <Text label="支払者" value={r.payer} max={30} onChange={(payer) => set({ payer })} />
              <Text label="支払者の所在地か法人番号" value={r.address} max={60} wide onChange={(address) => set({ address })} />
              <Yen label="支払金額（円）" value={r.pay} onChange={(pay) => set({ pay })} />
              <Yen label="源泉徴収税額（円）" value={r.tax} onChange={(tax) => set({ tax })} />
              <Yen label="社会保険料等の金額（円）" value={r.social} onChange={(social) => set({ social })} />
              {r.kind === 'salary' && <Yen label="生命保険料の控除額（円）" value={r.life} onChange={(life) => set({ life })} />}
              {r.kind === 'salary' && <Yen label="地震保険料の控除額（円）" value={r.earthquake} onChange={(earthquake) => set({ earthquake })} />}
              {r.kind === 'salary' && <Yen label="住宅ローン控除の額（円。「控除可能額」があればその額）" value={r.housing} onChange={(housing) => set({ housing })} />}
              {r.kind === 'salary' && r.housing > 0 && <Day label="その家に住み始めた日" value={r.housingOn} onChange={(s) => set({ housingOn: s || null })} />}
            </>
          )}
        </Rows>
      ),
    },
    {
      id: 'insurance', title: '自分で払った保険料と掛金', state: asks('この年に払った額') ? 'まだ' : insured > 0 ? yen(insured) : '無い', keys: ['social', 'small', 'life', 'earthquake'],
      body: (d, put) => (
        <>
          <Paid name="国民健康保険・国民年金など" hint="国民年金" rows={d.social} onChange={(social) => put({ social })} />
          <Rows name="小規模企業共済・iDeCo" rows={d.small} max={BK_INCOME_LIMITS.lines} blank={(): BkIncomeSmall => ({ kind: 'mutual', amount: null })} onChange={(small) => put({ small })}>
            {(r, set) => <><Pick label="種類" value={r.kind} options={BK_INCOME_SMALL} asIs onChange={(s) => set({ kind: s as BkIncomeSmallKind })} /><Amount label="この年に払った額（円）" value={r.amount} blank="" onChange={(amount) => set({ amount })} /></>}
          </Rows>
          <Policies name="生命保険の証明書" kinds={BK_INCOME_LIFE} first="newGeneral" rows={d.life} onChange={(life) => put({ life })} />
          <Policies name="地震保険の証明書" kinds={BK_INCOME_QUAKE} first="quake" rows={d.earthquake} onChange={(earthquake) => put({ earthquake })} />
        </>
      ),
    },
    {
      id: 'medical', title: '医療費', state: a.medical.kind === 'none' ? '使わない' : asks('医療費') || asks('健康のための取組') || asks('買った医薬品') ? 'まだ' : yen(Math.max(0, spent.paid - spent.covered)), keys: ['medical'],
      body: (d, put) => <Medical m={d.medical} set={(p) => put({ medical: { ...d.medical, ...p } })} />,
    },
    {
      id: 'gifts', title: 'ふるさと納税などの寄附', state: asks('寄附した日') ? 'まだ' : a.gifts.length > 0 ? yen(total(a.gifts.map((g) => g.amount))) : '無い', keys: ['gifts', 'giftWays'],
      body: (d, put) => (
        <>
          <Rows name="寄附" rows={d.gifts} max={BK_INCOME_LIMITS.gifts} blank={(): BkIncomeGift => ({ to: '', kind: 'furusato', amount: 0, on: null, address: '', credit: null })} onChange={(gifts) => put({ gifts })}>
            {(r, set) => <><Text label="寄附した先" value={r.to} max={40} onChange={(to) => set({ to })} /><Text label="その所在地" value={r.address} max={60} onChange={(address) => set({ address })} /><Day label="寄附した日" value={r.on} onChange={(s) => set({ on: s || null })} /><Yen label="額（円）" value={r.amount} onChange={(amount) => set({ amount })} /><Pick label="種類" value={r.kind} options={BK_INCOME_GIFTS} asIs onChange={(s) => set({ kind: s as BkIncomeGiftKind, ...(s === 'furusato' ? { credit: null } : {}) })} />{r.kind !== 'furusato' && <Pick label="税額からも引ける寄附先" value={r.credit ?? ''} options={BK_INCOME_CREDITS} blank="当てはまらない" asIs onChange={(s) => set({ credit: (s || null) as BkIncomeCredit | null })} />}</>}
          </Rows>
          {d.gifts.some((g) => g.credit) && <div className="exp-grid">{(Object.keys(BK_INCOME_CREDITS) as BkIncomeCredit[]).filter((k) => d.gifts.some((g) => g.credit === k)).map((k) => <Pick key={k} label={`${BK_INCOME_CREDITS[k].replace(/（.*）/, '')}への寄附の引き方`} value={d.giftWays[k]} options={BK_INCOME_GIFT_WAYS} asIs onChange={(s) => put({ giftWays: { ...d.giftWays, [k]: s as BkIncomeGiftWay } })} />)}</div>}
        </>
      ),
    },
    {
      id: 'housing', title: '住宅ローン', state: !a.housing ? '使わない' : asks('住宅ローン') || asks('家の広さ') || asks('住まいに使う広さ') ? 'まだ' : yen(total(a.housing.loans.map((l) => l.balance))), keys: ['housing'],
      body: (d, put) => <Housing h={d.housing} year={v.year} set={(housing) => put({ housing })} />,
    },
    (v.losses.list.length > 0 || (books.filing === 'blue' && !v.losses.filed)) && {
      id: 'losses', title: '前の年からの赤字', state: asks('繰り越した赤字') ? 'まだ' : v.losses.list.length > 0 ? yen(total(v.losses.list.map((l) => l.amount))) : '無い', keys: ['losses'], fixed: v.losses.filed,
      body: (d, put) => v.losses.filed ? <ul className="bk-checks">{v.losses.list.map((l) => <li key={l.year}>{l.year} 年の赤字の残り {yen(l.amount)}（前の年の申告から）</li>)}</ul> : (
        <Rows name="繰り越した赤字" rows={d.losses} max={BK_INCOME_LIMITS.losses} blank={(): BkIncomeLoss => ({ year: v.year - 1 - d.losses.length, amount: 0 })} onChange={(losses) => put({ losses })}>
          {(r, set) => <><Pick label="赤字の年" value={String(r.year)} options={Object.fromEntries([1, 2, 3].map((n) => [String(v.year - n), `${v.year - n} 年`]))} onChange={(y) => set({ year: Number(y) })} /><Yen label="まだ引いていない額（円）" value={r.amount} onChange={(amount) => set({ amount })} /></>}
        </Rows>
      ),
    },
    books.withheld.length > 0 && {
      id: 'payers', title: '報酬から引かれた源泉所得税', state: asks('報酬から税金を引いた相手') ? 'まだ' : yen(total(books.withheld.map((w) => a.payers.find((p) => p.party === w.party)?.withheld ?? w.withheld))), keys: ['payers'],
      body: (d, put) => (
        <>{d.payers.map((p, i) => {
          const w = books.withheld.find((x) => x.party === p.party);
          const set = (x: Partial<typeof p>) => put({ payers: d.payers.map((y, k) => (k === i ? { ...y, ...x } : y)) });
          return <fieldset key={p.party} className="bk-options"><legend>{p.party || '相手の名前なし'}</legend><div className="exp-grid"><Text label="所在地か法人番号" value={p.address} max={60} wide onChange={(address) => set({ address })} /><Amount label="引かれた額（円。支払調書と違うとき）" value={p.withheld} blank={(w?.withheld ?? 0).toLocaleString('ja-JP')} onChange={(withheld) => set({ withheld })} /></div></fieldset>;
        })}</>
      ),
    },
    books.family > 0 && books.workers.length > 0 && {
      id: 'workers', title: '家族の従業員', state: asks('家族の従業員') ? 'まだ' : `${books.workers.length} 人`, keys: ['workers'], start: { workers: books.workers.map((w) => a.workers.find((x) => x.name === w.name) ?? { name: w.name, birthDate: null, months: 0, amount: null }) },
      body: (d, put) => (
        <>{d.workers.map((w, i) => {
          const set = (x: Partial<typeof w>) => put({ workers: d.workers.map((y, k) => (k === i ? { ...y, ...x } : y)) });
          return (
            <fieldset key={w.name} className="bk-options"><legend>{w.name}</legend><div className="exp-grid">
              <Day label="生年月日" value={w.birthDate} onChange={(s) => set({ birthDate: s || null })} />
              <label>働いた月数<input type="number" min={0} max={12} value={w.months || ''} onChange={(e) => set({ months: Number(e.target.value) || 0 })} /></label>
              {d.workers.length > 1 && <Amount label="給与の額（円）" value={w.amount} blank="" onChange={(amount) => set({ amount })} />}
            </div></fieldset>
          );
        })}</>
      ),
    },
    {
      id: 'others', title: '予定納税・住民税・開業', state: asks('事業を始めた日') ? 'まだ' : a.prepaid > 0 ? `予定納税 ${yen(a.prepaid)}` : '', keys: ['prepaid', 'resident', 'openedOn', 'closedOn', 'otherOffice'],
      body: (d, put) => (
        <>
          <div className="exp-grid">
            <Yen label="7 月と 11 月に納めた予定納税（円）" value={d.prepaid} onChange={(prepaid) => put({ prepaid })} />
            <Pick label="住民税の納め方（給与・年金のほかの分）" value={d.resident} options={{ self: '自分で納める', salary: '給与から引く' }} asIs onChange={(s) => put({ resident: s === 'salary' ? 'salary' : 'self' })} />
            <Day label={`${v.year} 年に事業を始めた日`} value={d.openedOn} onChange={(s) => put({ openedOn: s || null })} />
            <Day label={`${v.year} 年に事業をやめた日`} value={d.closedOn} onChange={(s) => put({ closedOn: s || null })} />
          </div>
          <Check label="住所と別の都道府県に、事務所や店がある" value={d.otherOffice} onChange={(otherOffice) => put({ otherOffice })} />
        </>
      ),
    },
  ];
  return list.filter((x): x is Group => !!x);
}
