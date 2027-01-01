/**
 * @file 会計の「決算」（仕様書 第58.18節）。9 つの項目を上から確かめ、決算の仕訳を入れて、決算の書類を作る画面。
 * 個人事業会計（第61.10節）では 6 つの項目で、固定資産に事業に使う割合を入れられる。決算書は「決算書」のタブ。
 *
 * 欄の値は、入れたときに残す（仕訳は入らない）。仕訳が入るのは「仕訳を入れる」を押したときだけ（お金の確定。第9.4.0節）。
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  BK_ASSET_KIND_LABELS, BK_BAD_DEBT_LABELS, BK_CLOSING_LABELS, BK_DEP_LABELS, BK_INCENTIVE_KINDS, BK_INCENTIVE_LABELS, BK_INCENTIVE_PLANS, BK_MEASURES, BK_SIMPLE_KINDS, bkMonthEnd, bkShiftMonth, bkTaxRuleAt,
  type BkAccount, type BkAsset, type BkAssetIncentive, type BkAssetKind, type BkAssetOption, type BkBadDebtWay, type BkClosingAnswers, type BkClosingKind, type BkClosingStep, type BkClosingView, type BkDepMethod, type BkInterim, type BkMeasureId,
} from '@m2office/shared';
import { api, describeError, type AccountingOverview } from './api.js';
import { AccountSelect, monthText } from './AccountingEntry.js';
import { ExpenseNoteText, yen, type ExpenseNote } from './ExpenseForm.js';

const STATE: Record<BkClosingStep['state'], string> = { todo: 'まだ', posted: '仕訳を入れました', stale: '数字が変わりました', confirmed: '確かめました', none: '該当なし' };
const ended = (s: BkClosingStep) => s.state === 'posted' || s.state === 'confirmed' || s.state === 'none';
/** 入れた字を円の整数にする。空か読めなければ `null`。 */
export const toYen = (s: string): number | null => { const n = Number(s.replace(/[,，円\s]/g, '').replace(/^[△▲−ー]/, '-')); return s.trim() === '' || !Number.isFinite(n) ? null : Math.round(n); };

/** 額の欄。入れ終わったとき（欄を離れるか Enter）に残す。 */
export function YenInput({ label, value, onSave, hint }: { label: string; value: number | null; onSave: (n: number | null) => void; hint?: string }) {
  const shown = value === null ? '' : value.toLocaleString('ja-JP');
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const done = () => { const n = toYen(text); if (n !== value) onSave(n); else setText(shown); };
  return <label>{label}<input inputMode="numeric" value={text} placeholder={hint} onChange={(e) => setText(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } }} /></label>;
}

type Save = (patch: Partial<BkClosingAnswers>) => void;
interface Body { v: BkClosingView; accounts: BkAccount[]; save: Save; locked: boolean; sole: boolean }

/** 「年度の見込み」で選んだものの、決算での確かめと、残しておく書類（第58.21.5節）。 */
const CHOSEN: Record<BkMeasureId, string> = {
  wages: '「申告」の「法人税」の「賃上げの控除」で、役員の家族への給与と助成金を確かめます。給与の台帳と、認定があればその写しを残します',
  invest: '買ったものを台帳に入れ、「設備の特例」でこの特例を選びます。仕様の分かる書類と請求書を残します',
  strengthen: '買ったものを台帳に入れ、「設備の特例」でこの特例を選びます。計画の申請書と認定書の写し（確認書があればその写しも）を、申告に付けます',
  small: '台帳で「少額の特例」を選びます。年度のうちに使い始めたものだけです',
  fund: '払った掛金が、費用の科目に入っているかを確かめます。「申告」の「法人税」の「経営セーフティ共済」に、払った額を入れます',
  bonus: '「未払」で入れます。一人ずつに伝えた記録と、1 か月以内に全員に払った記録を残します',
  prepay: '「前払」で分けずに、費用のままにします。年払いの契約書を残します',
  foodRule: '年度の終わりの日までに出した、届出書の写しを残します。「期限」で「出した」を入れると、この年度の計算が原則に変わります',
  consumption: '年度の終わりの日までに出した、届出書の写しを残します',
  carryback: '「申告」の「法人税」の「赤字を前の年度に戻す」で条件を確かめ、申告書と同じ日に還付請求書を出します',
};

/** 決算の画面。 */
export function AccountingClosing({ o, changeKey, onChanged, sole = false, onStatement }: { o: AccountingOverview; changeKey: string; onChanged: () => void; sole?: boolean; onStatement?: () => void }) {
  const [v, setV] = useState<BkClosingView | null>(null);
  const [year, setYear] = useState<string | undefined>();
  const [open, setOpen] = useState<BkClosingKind | null>(null);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback((y?: string) => api.accounting.closing(y).then((r) => { setV(r.closing); setYear(r.closing.to); setOpen((cur) => cur ?? r.closing.steps.find((s) => !ended(s))?.kind ?? null); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '読めませんでした') })), []);
  useEffect(() => { void load(year); }, [load, year, changeKey, o.open]);
  const run = async (fn: () => Promise<{ closing: BkClosingView } | void>, done = '') => {
    setBusy(true);
    try { const r = await fn(); if (r) setV(r.closing); else await load(year); setNote(done ? { kind: 'ok', text: done } : null); } catch (e) { setNote({ kind: 'error', text: describeError(e, 'うまくいきませんでした') }); } finally { setBusy(false); }
  };
  if (!v) return <><ExpenseNoteText note={note} />{!note && <p className="muted">読み込み中…</p>}</>;
  const save: Save = (patch) => void run(() => api.accounting.answerClosing(v.to, patch));
  const act = (s: BkClosingStep, action: 'post' | 'none' | 'confirm' | 'undo') => run(async () => {
    const r = await api.accounting.actClosing(v.to, s.kind, action);
    if (action !== 'undo') setOpen(r.closing.steps.find((x) => !ended(x))?.kind ?? null);
    onChanged();
    return r;
  }, action === 'undo' ? '元に戻しました。' : `「${BK_CLOSING_LABELS[s.kind]}」を終えました。`);
  const write = (format: 'closing' | 'minutes') => run(async () => {
    const { name, notes } = await api.accounting.exportFile({ format, from: v.from, to: v.to });
    setNote({ kind: 'ok', text: `「${name}」を作りました。${notes.map((n) => `${n}。`).join('')}` });
    return { closing: v };
  });
  const left = v.steps.filter((s) => !ended(s)).length;
  const body: Body = { v, accounts: o.accounts, save, locked: v.locked, sole };
  const bodies: Record<BkClosingKind, () => ReactNode> = {
    assets: () => <Assets {...body} onChanged={() => void load(year)} />, inventory: () => <Inventory {...body} />, accruals: () => <Accruals {...body} />, prepaids: () => <Prepaids {...body} />, 'bad-debts': () => <BadDebts {...body} />,
    officer: () => <Officer {...body} />, entertainment: () => <Entertainment {...body} />, consumption: () => <Consumption {...body} simple={bkTaxRuleAt(o.settings, v.from) === 'simple'} exempt={o.settings.taxpayer === 'exempt'} />, corporate: () => <Corporate {...body} />,
  };
  return (
    <div className="exp-review bk-closing">
      <div className="row wrap exp-bar">
        {sole
          ? <label>年<select value={v.to} onChange={(e) => { setOpen(null); setYear(e.target.value); }}>{v.years.map((y) => <option key={y} value={y}>{y.slice(0, 4)} 年</option>)}</select></label>
          : <label>年度<select value={v.to} onChange={(e) => { setOpen(null); setYear(e.target.value); }}>{v.years.map((y) => <option key={y} value={y}>{monthText(bkShiftMonth(y, -11))} から {monthText(y)}</option>)}</select></label>}
        <span className="muted small">{v.locked ? '閉じてあります' : left === 0 ? 'すべて終わりました' : `残り ${left} つ`}</span>
        <span className="grow" />
        {sole ? onStatement && <button className="btn ghost small" onClick={onStatement}>決算書を開く</button> : (
          <>
            <button className="btn ghost small" disabled={busy} onClick={() => void write('closing')}>決算の書類</button>
            <button className="btn ghost small" disabled={busy} onClick={() => void write('minutes')}>株主総会の議事録</button>
          </>
        )}
      </div>
      {v.why && !v.locked && <p className="exp-warn small">{v.why}</p>}
      <ExpenseNoteText note={note} />
      {v.chosen.length > 0 && <section className="exp-month"><h3>「年度の見込み」で選んだもの</h3><ul className="bk-checks small">{v.chosen.map((x) => <li key={x.id}><strong>{BK_MEASURES[x.id]}{x.amount ? `（${yen(x.amount)}）` : ''}</strong>　{CHOSEN[x.id]}</li>)}</ul></section>}
      <ul className="exp-list">
        {v.steps.map((s) => (
          <li key={s.kind} className="exp-item">
            <button className="bk-step" aria-expanded={open === s.kind} onClick={() => setOpen(open === s.kind ? null : s.kind)}>
              <span className="exp-name">{BK_CLOSING_LABELS[s.kind]}</span><span className={`bk-state is-${s.state}`}>{STATE[s.state]}</span>
            </button>
            {open === s.kind && (
              <div className="bk-detail exp-outside">
                {bodies[s.kind]()}
                {s.stop && s.state !== 'none' && <p className="exp-warn small">{s.stop}</p>}
                {!s.stop && s.lines.length > 0 && <Lines lines={s.lines} accounts={o.accounts} />}
                {s.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
                {!v.locked && (
                  <div className="row wrap">
                    {s.kind === 'officer' || s.kind === 'entertainment'
                      ? <button className="btn small" disabled={busy || !!v.why || s.state === 'confirmed'} onClick={() => void act(s, 'confirm')}>確かめた</button>
                      : <button className="btn small" disabled={busy || !!v.why || !!s.stop || (s.state === 'posted') || (s.lines.length === 0 && s.entryIds.length === 0)} onClick={() => void act(s, 'post')}>{s.state === 'stale' ? '入れ直す' : '仕訳を入れる'}</button>}
                    {s.state !== 'none' && <button className="btn ghost small" disabled={busy || !!v.why} onClick={() => void act(s, 'none')}>該当なし</button>}
                    {(ended(s) || s.state === 'stale') && <button className="btn ghost small" disabled={busy || !!v.why} onClick={() => void act(s, 'undo')}>元に戻す</button>}
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 入れる仕訳。 */
function Lines({ lines, accounts }: { lines: BkClosingStep['lines']; accounts: BkAccount[] }) {
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  return (
    <div className="table-scroll"><table className="table bk-table" aria-label="入れる仕訳">
      <thead><tr><th>科目</th><th className="num">借方</th><th className="num">貸方</th></tr></thead>
      <tbody>{lines.map((l) => <tr key={`${l.side}${l.accountId}`}><th scope="row">{name(l.accountId)}</th><td className="num">{l.side === 'debit' ? l.amount.toLocaleString('ja-JP') : ''}</td><td className="num">{l.side === 'credit' ? l.amount.toLocaleString('ja-JP') : ''}</td></tr>)}</tbody>
    </table></div>
  );
}

// ---- 固定資産 ---------------------------------------------------------------------------------------

type AssetDraft = Record<string, unknown> & { name: string; cost: number | null };

function Assets({ v, accounts, save, locked, sole, onChanged }: Body & { onChanged: () => void }) {
  const [edit, setEdit] = useState<AssetDraft | null>(null);
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  if (edit) return <AssetForm key={String(edit['id'] ?? edit['entryId'] ?? 'new')} v={v} accounts={accounts} sole={sole} start={edit} onDone={(changed) => { setEdit(null); if (changed) onChanged(); }} />;
  return (
    <>
      {v.assets.length > 0 && (
        <div className="table-scroll"><table className="table bk-table">
          <thead><tr><th>資産</th><th className="num">始め</th><th className="num">償却費</th><th className="num">終わり</th><th>方法</th><th /></tr></thead>
          <tbody>{v.assets.map((a) => (
            <tr key={a.id}><th scope="row">{a.name}</th><td className="num">{(a.year.opening + a.year.added).toLocaleString('ja-JP')}</td><td className="num" title={a.year.how}>{a.year.amount.toLocaleString('ja-JP')}</td><td className="num">{a.year.closing.toLocaleString('ja-JP')}</td>
              <td className="bk-words">{BK_DEP_LABELS[a.method]}{a.lifeYears ? `・${a.lifeYears} 年` : ''}{a.businessPct !== null && a.businessPct < 100 ? `・事業 ${a.businessPct}%` : ''}</td><td><button className="link small" onClick={() => setEdit({ ...a })}>直す</button></td></tr>
          ))}</tbody>
        </table></div>
      )}
      {!locked && v.candidates.map((x) => (
        <div key={x.entryId} className="row wrap exp-bar">
          <span className="exp-name">{x.memo || x.party || name(x.accountId)}</span><span className="muted small">{x.date}・{[x.memo && x.party, name(x.accountId)].filter(Boolean).join('・')}</span><span className="grow" /><span className="exp-amount">{yen(x.cost)}</span>
          <button className="btn ghost small" onClick={() => setEdit({ name: x.memo || x.party, cost: x.cost, acquiredOn: x.date, entryId: x.entryId, bookedAccountId: x.accountId, ask: true })}>台帳に入れる</button>
          <button className="link small" onClick={() => save({ notAssets: [...v.answers.notAssets, x.entryId] })}>資産ではない</button>
        </div>
      ))}
      {v.assetGaps.map((g) => <p key={g.accountId} className="exp-warn small">{name(g.accountId)}: 台帳は {yen(g.register)}、帳簿は {yen(g.books)} です。台帳に無い資産か、始めの残高を確かめてください。</p>)}
      {!locked && <div className="row"><button className="link small" onClick={() => setEdit({ name: '', cost: null, acquiredOn: '', openingMonth: v.from, openingBook: null, own: true })}>前から持っている資産を足す</button></div>}
    </>
  );
}

/** 固定資産を台帳に入れる・直す欄。処理ごとに、この年度に費用になる額を並べて選ぶ。 */
function AssetForm({ v, accounts, start, onDone, sole }: { v: BkClosingView; accounts: BkAccount[]; start: AssetDraft; onDone: (changed: boolean) => void; sole: boolean }) {
  const [a, setA] = useState<AssetDraft>({ kind: 'equipment', ...start });
  const [options, setOptions] = useState<BkAssetOption[]>([]);
  const [note, setNote] = useState<ExpenseNote>(null);
  const [busy, setBusy] = useState(start['ask'] === true);
  const kind = a['kind'] as BkAssetKind;
  const set = (patch: Record<string, unknown>) => setA((cur) => ({ ...cur, ...patch }));
  const s = (k: string) => (a[k] === null || a[k] === undefined ? '' : String(a[k]));
  const used = a['usedMonths'] !== null && a['usedMonths'] !== undefined;
  const carried = !!a['openingMonth'];
  const disposal = a['disposal'] as BkAsset['disposal'] | undefined;
  // 帳簿から拾った買い物は、AI に種類を選ばせてから出す
  useEffect(() => {
    if (start['ask'] !== true) return;
    api.accounting.guessAsset({ entryId: start['entryId'] }).then(({ guess }) => { set({ kind: guess.kind, lifeCode: guess.code, ...(guess.name ? { name: guess.name } : {}) }); if (guess.note) setNote({ kind: 'ok', text: guess.note }); })
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '種類を選べませんでした') })).finally(() => setBusy(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const key = JSON.stringify([kind, a['lifeCode'], a['legalYears'], a['usedMonths'], a.cost, a['acquiredOn'], a['serviceOn'], a['openingMonth'], a['openingBook'], a['incentive'], disposal]);
  useEffect(() => {
    if (busy || !a.cost || !a['acquiredOn'] || !a.name) return undefined;
    const t = setTimeout(() => { api.accounting.assetOptions(v.to, { ...a, method: undefined }).then((r) => { setOptions(r.options); setA((cur) => (cur['method'] === 'manual' || r.options.some((x) => x.method === cur['method']) ? cur : { ...cur, method: r.options[0]?.method ?? cur['method'] })); }).catch(() => setOptions([])); }, 250);
    return () => clearTimeout(t);
  }, [key, busy, v.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); onDone(true); } catch (e) { setNote({ kind: 'error', text: describeError(e, '保存できませんでした') }); setBusy(false); } };
  const lives = v.lives.filter((l) => l.kind === kind);
  const incentive = (a['incentive'] ?? null) as BkAssetIncentive | null;
  const laws = (Object.keys(BK_INCENTIVE_LABELS) as (keyof typeof BK_INCENTIVE_LABELS)[]).filter((k) => BK_INCENTIVE_KINDS[k.split(':')[0] as BkAssetIncentive['law']].includes(kind));
  return (
    <form className="card exp-form" onSubmit={(e) => { e.preventDefault(); void submit(() => api.accounting.saveAsset(a)); }}>
      <div className="exp-grid">
        <label>名前<input autoFocus value={a.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} /></label>
        <label>種類<select value={kind} onChange={(e) => set({ kind: e.target.value, lifeCode: '', legalYears: null, incentive: null })}>{(Object.entries(BK_ASSET_KIND_LABELS) as [BkAssetKind, string][]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {kind !== 'land' && <label className="exp-wide">何に当たるか<select value={s('lifeCode')} onChange={(e) => set({ lifeCode: e.target.value, legalYears: lives.find((l) => l.code === e.target.value)?.years ?? null })}><option value="">一覧に無い（年数を入れる）</option>{lives.map((l) => <option key={l.code} value={l.code}>{l.label}（{l.years} 年）</option>)}</select></label>}
        {kind !== 'land' && !a['lifeCode'] && <label>耐用年数<input inputMode="numeric" value={s('legalYears')} onChange={(e) => set({ legalYears: toYen(e.target.value) })} /></label>}
        <label>買った日<input type="date" value={s('acquiredOn')} onChange={(e) => set({ acquiredOn: e.target.value })} /></label>
        <label>使い始めた日<input type="date" value={s('serviceOn') || s('acquiredOn')} min={s('acquiredOn')} onChange={(e) => set({ serviceOn: e.target.value })} /></label>
        <label>取得価額（円）<input inputMode="numeric" value={a.cost === null ? '' : a.cost.toLocaleString('ja-JP')} onChange={(e) => set({ cost: toYen(e.target.value) })} /></label>
        {carried && <label>{monthText(s('openingMonth'))}の始めの帳簿の価額<input inputMode="numeric" value={a['openingBook'] === null || a['openingBook'] === undefined ? '' : Number(a['openingBook']).toLocaleString('ja-JP')} onChange={(e) => set({ openingBook: toYen(e.target.value) })} /></label>}
        {/* 個人事業で、自家用車のように暮らしにも使うもの。残りの償却費は事業主貸になる（第61.10節） */}
        {sole && kind !== 'land' && <label>事業に使う割合（%）<input inputMode="numeric" value={a['businessPct'] === null || a['businessPct'] === undefined ? '' : String(a['businessPct'])} placeholder="100" onChange={(e) => set({ businessPct: e.target.value.trim() === '' ? null : toYen(e.target.value) })} /></label>}
        {used && <label>買ったときまでにたっていた月の数<input inputMode="numeric" value={s('usedMonths')} onChange={(e) => set({ usedMonths: toYen(e.target.value) ?? 0 })} /></label>}
      </div>
      {kind !== 'land' && kind !== 'software' && <label className="exp-check"><input type="checkbox" checked={used} onChange={(e) => set({ usedMonths: e.target.checked ? 12 : null, ...(e.target.checked ? { incentive: null } : {}) })} />中古で買った</label>}
      {!sole && !used && (incentive || (!carried && laws.length > 0 && (kind === 'vehicle' || Number(a['cost'] ?? 0) >= 300_000))) && <Incentive value={incentive} laws={laws} onChange={(x) => set({ incentive: x })} />}
      {options.length > 0 && (
        <fieldset className="bk-options"><legend>{sole ? 'この年に費用にする額' : 'この年度に費用にする額'}</legend>
          {options.map((x) => <label key={x.method} className="exp-check"><input type="radio" name="method" checked={a['method'] === x.method} onChange={() => set({ method: x.method })} /><span><b>{yen(x.thisYear)}</b>　{x.label}<span className="muted small">　{x.note}</span></span></label>)}
          <label className="exp-check"><input type="radio" name="method" checked={a['method'] === 'manual'} onChange={() => set({ method: 'manual' satisfies BkDepMethod })} /><span>額を手で入れる</span></label>
          {a['method'] === 'manual' && <YenInput label="この年度の償却費" value={(a['manual'] as Record<string, number> | undefined)?.[v.to] ?? null} onSave={(n) => set({ manual: { ...(a['manual'] as object), [v.to]: n ?? 0 } })} />}
        </fieldset>
      )}
      {!!a['id'] && (
        <>
          <label className="exp-check"><input type="checkbox" checked={!!disposal} onChange={(e) => set({ disposal: e.target.checked ? { on: bkMonthEnd(v.to), kind: 'scrap', amount: 0, accountId: null } : null })} />捨てた・売った</label>
          {disposal && (
            <div className="exp-grid">
              <label>日付<input type="date" value={disposal.on} onChange={(e) => set({ disposal: { ...disposal, on: e.target.value } })} /></label>
              <label>どちらか<select value={disposal.kind} onChange={(e) => set({ disposal: { ...disposal, kind: e.target.value } })}><option value="scrap">捨てた</option><option value="sale">売った</option></select></label>
              {disposal.kind === 'sale' && <><YenInput label="売った額（税込の円）" value={disposal.amount || null} onSave={(n) => set({ disposal: { ...disposal, amount: n ?? 0 } })} /><label>そのお金が、いま入っている科目<AccountSelect accounts={accounts} value={disposal.accountId ?? ''} onChange={(id) => set({ disposal: { ...disposal, accountId: id } })} /></label></>}
            </div>
          )}
        </>
      )}
      <ExpenseNoteText note={note} />
      <div className="row wrap">
        <button className="btn small" disabled={busy || !a.name || !a.cost || !a['acquiredOn']}>{busy ? 'お待ちください…' : '保存'}</button><button type="button" className="btn ghost small" onClick={() => onDone(false)}>キャンセル</button>
        {!!a['id'] && <button type="button" className="link small" disabled={busy} onClick={() => void submit(() => api.accounting.removeAsset(String(a['id'])))}>台帳から外す</button>}
      </div>
    </form>
  );
}

/** 設備の特例（第58.31.19節）を選ぶ欄。選んだものに要る答えだけを出す。 */
function Incentive({ value, laws, onChange }: { value: BkAssetIncentive | null; laws: (keyof typeof BK_INCENTIVE_LABELS)[]; onChange: (v: BkAssetIncentive | null) => void }) {
  const blank = { plan: null, use: '', certifiedOn: null, confirmedOn: null, number: '', checked: false };
  const put = (p: Partial<BkAssetIncentive>) => onChange({ ...value!, ...p });
  const plan = value?.law === 'strengthen' ? value.plan : null;
  return (
    <>
      <div className="exp-grid">
        <label className="exp-wide">設備の特例<select value={value ? `${value.law}:${value.way}` : ''} onChange={(e) => { const [law, way] = e.target.value.split(':') as [BkAssetIncentive['law'], BkAssetIncentive['way']]; onChange(e.target.value ? { ...blank, ...(value?.law === law ? value : { use: value?.use ?? '' }), law, way } : null); }}>
          <option value="">使わない</option>{laws.map((k) => <option key={k} value={k}>{BK_INCENTIVE_LABELS[k]}</option>)}
        </select></label>
        {value && <label>何に使う設備か<input value={value.use} maxLength={30} placeholder="例: 食料品製造用設備" onChange={(e) => put({ use: e.target.value })} /></label>}
        {value?.law === 'strengthen' && <label className="exp-wide">設備の区分<select value={value.plan ?? ''} onChange={(e) => put({ plan: (e.target.value || null) as BkAssetIncentive['plan'] })}><option value="">選んでください</option>{Object.entries(BK_INCENTIVE_PLANS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>}
        {value?.law === 'strengthen' && <label>経営力向上計画の認定の日<input type="date" value={value.certifiedOn ?? ''} onChange={(e) => put({ certifiedOn: e.target.value || null })} /></label>}
        {plan && plan !== 'productivity' && <><label>経済産業大臣の確認の日<input type="date" value={value!.confirmedOn ?? ''} onChange={(e) => put({ confirmedOn: e.target.value || null })} /></label><label>確認書の番号<input value={value!.number} maxLength={30} onChange={(e) => put({ number: e.target.value })} /></label></>}
      </div>
      {value && <label className="exp-check"><input type="checkbox" checked={value.checked} onChange={(e) => put({ checked: e.target.checked })} /><span>{value.law === 'invest' ? '対象の業種で、自分の会社の仕事に使う。貸し出していない。補助金で取得価額を減らしていない。工具は測定か検査に使うもの、車は 3.5 トン以上の貨物車で、対象から外れる会社でもない' : '認定を受けた計画に載せた設備を、対象の業種で、自分の会社の仕事に使う。貸し出していない。補助金で取得価額を減らしていない。対象から外れる年度でもない'}</span></label>}
    </>
  );
}

// ---- 棚卸・未払・前払・貸倒 --------------------------------------------------------------------------

function Inventory({ v, save }: Body) {
  const { stock, before } = v.inventory;
  return (
    <>
      <div className="exp-grid"><YenInput label={`${monthText(v.to)}末の在庫の額（円）`} value={v.answers.inventory} onSave={(n) => save({ inventory: n })} /></div>
      {before !== 0 && <p className="muted small">帳簿の在庫は {yen(before)} です。</p>}
      {stock && <div className="row wrap exp-bar"><span className="small">在庫管理の数と仕入価格では {yen(stock.value)}{stock.missing > 0 && `（仕入価格の無い ${stock.missing} 品目を除く）`}</span>{v.answers.inventory !== stock.value && <button className="btn ghost small" onClick={() => save({ inventory: stock.value })}>この額を使う</button>}</div>}
    </>
  );
}

function Accruals({ v, save, locked }: Body) {
  const on = (r: { entryId: string; accountId: string }) => v.answers.accruals.some((x) => x.entryId === r.entryId && x.accountId === r.accountId);
  if (v.accrualRows.length === 0) return <p className="muted small">年度の後の 2 か月に払った費用は、まだありません。</p>;
  return (
    <>
      <p className="small">年度が終わってから払ったもののうち、{monthText(v.to)}までの分を選んでください。</p>
      <ul className="exp-list">{v.accrualRows.map((r) => (
        <li key={`${r.entryId}${r.accountId}`}><label className="exp-check"><input type="checkbox" disabled={locked} checked={on(r)} onChange={(e) => save({ accruals: e.target.checked ? [...v.answers.accruals, { entryId: r.entryId, accountId: r.accountId, amount: r.amount }] : v.answers.accruals.filter((x) => x.entryId !== r.entryId || x.accountId !== r.accountId) })} />
          <span>{r.party || r.memo || '相手なし'}　{yen(r.amount)}<span className="muted small">　{r.date}{r.party && r.memo ? `・${r.memo}` : ''}{r.likely ? '・毎月払っている相手' : ''}</span></span></label></li>
      ))}</ul>
    </>
  );
}

function Prepaids({ v, save, locked }: Body) {
  type P = BkClosingAnswers['prepaids'][number];
  const [draft, setDraft] = useState<Record<string, { from: string; to: string }>>({});
  if (v.prepaidRows.length === 0) return <p className="muted small">期間のありそうな費用は、見つかりませんでした。</p>;
  const commit = (r: { entryId: string; accountId: string }, p: { from: string; to: string }) => {
    setDraft((d) => ({ ...d, [r.entryId + r.accountId]: p }));
    const rest = v.answers.prepaids.filter((x) => x.entryId !== r.entryId || x.accountId !== r.accountId);
    const had = rest.length !== v.answers.prepaids.length;
    if (p.from && p.to && p.from <= p.to) save({ prepaids: [...rest, { entryId: r.entryId, accountId: r.accountId, ...p } satisfies P] }); else if (had) save({ prepaids: rest });
  };
  return (
    <>
      <p className="small">{monthText(bkShiftMonth(v.to, 1))}から後の分を含むものに、期間を入れてください。</p>
      <ul className="exp-list">{v.prepaidRows.map((r) => {
        const p = draft[r.entryId + r.accountId] ?? v.answers.prepaids.find((x) => x.entryId === r.entryId && x.accountId === r.accountId) ?? { from: '', to: '' };
        return (
          <li key={r.entryId + r.accountId} className="row wrap exp-bar"><span>{r.party || r.memo || '相手なし'}　{yen(r.amount)}<span className="muted small">　{r.date}{r.party && r.memo ? `・${r.memo}` : ''}</span></span><span className="grow" />
            <input type="month" aria-label="期間の始めの月" disabled={locked} value={p.from} onChange={(e) => commit(r, { from: e.target.value, to: p.to })} /><span className="small">から</span><input type="month" aria-label="期間の終わりの月" disabled={locked} value={p.to} onChange={(e) => commit(r, { from: p.from, to: e.target.value })} /></li>
        );
      })}</ul>
      <p className="muted small">1 年以内の分を毎年同じに払っているものは、入れなくてもかまいません（払った年度の費用のまま）。</p>
    </>
  );
}

function BadDebts({ v, save, locked }: Body) {
  if (v.receivables.length === 0) return <p className="muted small">長く入金の無い請求書は、ありません。</p>;
  return (
    <ul className="exp-list">{v.receivables.map((r) => {
      const way = v.answers.badDebts.find((x) => x.ref === r.ref)?.way ?? '';
      return (
        <li key={r.ref}><div className="row wrap exp-bar"><span>{r.party || '相手なし'}　{yen(r.amount)}<span className="muted small">　{r.date}・{r.months} か月</span></span><span className="grow" />
          <select aria-label={`${r.party}の売掛金`} disabled={locked} value={way} onChange={(e) => { const rest = v.answers.badDebts.filter((x) => x.ref !== r.ref); save({ badDebts: e.target.value ? [...rest, { ref: r.ref, way: e.target.value as BkBadDebtWay }] : rest }); }}>
            <option value="">回収を続ける</option>{(Object.entries(BK_BAD_DEBT_LABELS) as [BkBadDebtWay, { label: string }][]).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</select></div>
          {way && <p className="muted small">残しておく書類: {BK_BAD_DEBT_LABELS[way].papers}</p>}</li>
      );
    })}</ul>
  );
}

// ---- 損金にならない額・税 ----------------------------------------------------------------------------

function Officer({ v, save }: Body) {
  const list = v.officer.months;
  if (list.every((m) => m.amount === 0)) return <p className="muted small">役員の報酬は、帳簿にありません。</p>;
  return (
    <>
      <div className="table-scroll"><table className="table bk-table"><thead><tr>{list.map((m) => <th key={m.month} className="num">{Number(m.month.slice(5))} 月</th>)}</tr></thead><tbody><tr>{list.map((m) => <td key={m.month} className="num">{m.amount.toLocaleString('ja-JP')}</td>)}</tr></tbody></table></div>
      <div className="exp-grid"><YenInput label="損金にならない額（円）" value={v.answers.officerExcess ?? v.officer.excess} onSave={(n) => save({ officerExcess: n })} /></div>
      {v.officer.excess > 0 && <p className="small">年度の途中で額が変わっています。役職が変わった・業績が大きく悪くなったなどのわけがあれば、0 に直せます。前もって税務署に届けた賞与も、0 に直してください。</p>}
    </>
  );
}

function Entertainment({ v, save }: Body) {
  return (
    <>
      <p className="small">交際費は {yen(v.entertainment.total)}、費用と認められる上限は {yen(v.entertainment.limit)} です。{v.entertainment.over > 0 && <b>{yen(v.entertainment.over)}が損金になりません。</b>}</p>
      <div className="exp-grid"><YenInput label="そのうち 1 人 1 万円以下の飲食（円）" value={v.answers.smallDining || null} onSave={(n) => save({ smallDining: n ?? 0 })} /></div>
    </>
  );
}

/** 中間に納めた額と、いま入っている科目。 */
function Interim({ value, accounts, onSave }: { value: BkInterim | null; accounts: BkAccount[]; onSave: (v: BkInterim | null) => void }) {
  const [d, setD] = useState({ amount: value?.amount ?? null, accountId: value?.accountId ?? '' });
  const set = (n: { amount: number | null; accountId: string }) => { setD(n); if (n.amount && n.accountId) onSave({ amount: n.amount, accountId: n.accountId }); else if (value) onSave(null); };
  return <><YenInput label="年度の中で、中間に納めた額（円）" value={d.amount} onSave={(amount) => set({ ...d, amount })} />{!!d.amount && <label>その額が、いま入っている科目<AccountSelect accounts={accounts} value={d.accountId} onChange={(accountId) => set({ ...d, accountId })} />{!d.accountId && <span className="exp-warn small">選ぶと、納めた額を差し引きます</span>}</label>}</>;
}


function Consumption({ v, accounts, save, sole, simple, exempt }: Body & { simple: boolean; exempt: boolean }) {
  if (exempt) return null;
  const c = v.consumption;
  return (
    <>
      <p className="small">受け取った消費税 {yen(c.received)}　払った消費税 {yen(c.paid)}　<b>{c.due >= 0 ? `納める額 ${yen(c.due)}` : `戻る額 ${yen(-c.due)}`}</b></p>
      <div className="exp-grid">
        {simple && <label>事業の種類<select value={v.answers.simpleRate ?? ''} onChange={(e) => save({ simpleRate: e.target.value ? Number(e.target.value) : null })}><option value="">選んでください</option>{BK_SIMPLE_KINDS.map((k) => <option key={k.kind} value={k.rate}>{k.label}（{k.rate}%）</option>)}</select></label>}
        <Interim value={v.answers.interimConsumption} accounts={accounts} onSave={(interimConsumption) => save({ interimConsumption })} />
      </div>
      <Founded v={v} save={save} sole={sole} />
    </>
  );
}

const Founded = ({ v, save, sole }: Pick<Body, 'v' | 'save' | 'sole'>) => (v.partial ? <label className="exp-check"><input type="checkbox" checked={v.answers.founded} onChange={(e) => save({ founded: e.target.checked })} />{sole ? '帳簿を付け始めた月に事業を始めた' : '帳簿を付け始めた月に設立した会社'}</label> : null);

function Corporate({ v, accounts, save, sole }: Body) {
  const a = v.answers;
  const t = v.tax;
  const [local, setLocal] = useState(a.local.business !== null || a.local.inhabitants !== null || a.local.perCapita !== null);
  const [rates, setRates] = useState(a.local.business?.map(String) ?? ['', '', '']);
  const num = (n: number) => n.toLocaleString('ja-JP');
  const saveRates = () => { const n = rates.map((r) => (r.trim() === '' ? null : Number(r))); save({ local: { ...a.local, business: n.every((x): x is number => x !== null && Number.isFinite(x)) ? n as [number, number, number] : null } }); };
  return (
    <>
      <div className="exp-grid">
        <YenInput label="資本金等の額（円）" value={a.capital} onSave={(capital) => save({ capital })} />
        <YenInput label="従業員の数（人）" value={a.employees} onSave={(employees) => save({ employees })} />
        <YenInput label="繰り越した欠損金（円）" value={a.carriedLoss || null} onSave={(n) => save({ carriedLoss: n ?? 0 })} />
        <YenInput label="この年度に納めた事業税（円）" value={a.businessTaxPaid || null} onSave={(n) => save({ businessTaxPaid: n ?? 0 })} />
        <YenInput label="罰金・延滞税など（円）" value={a.fines || null} onSave={(n) => save({ fines: n ?? 0 })} />
        <Interim value={a.interimCorporate} accounts={accounts} onSave={(interimCorporate) => save({ interimCorporate })} />
      </div>
      <Founded v={v} save={save} sole={sole} />
      <label className="exp-check"><input type="checkbox" checked={local} onChange={(e) => { setLocal(e.target.checked); if (!e.target.checked) { setRates(['', '', '']); save({ local: { business: null, inhabitants: null, perCapita: null } }); } }} />地方税の率を、会社の所在地に合わせて直す</label>
      {local && (
        <div className="exp-grid">
          {['事業税の率 %（年 400 万円まで）', '事業税の率 %（800 万円まで）', '事業税の率 %（超えた分）'].map((l, n) => <label key={l}>{l}<input inputMode="decimal" value={rates[n]} onChange={(e) => setRates(rates.map((x, k) => (k === n ? e.target.value : x)))} onBlur={saveRates} /></label>)}
          <label>法人税割の率 %（都道府県と市区町村の合計）<input inputMode="decimal" defaultValue={a.local.inhabitants ?? ''} onBlur={(e) => save({ local: { ...a.local, inhabitants: e.target.value.trim() === '' ? null : Number(e.target.value) } })} /></label>
          <YenInput label="均等割の合計（年額の円）" value={a.local.perCapita} onSave={(perCapita) => save({ local: { ...a.local, perCapita } })} />
        </div>
      )}
      {!t.stop && (
        <div className="table-scroll"><table className="table bk-table" aria-label="税額の見込み">
          <thead><tr><th /><th className="num">もとの額</th><th className="num">率</th><th className="num">額</th></tr></thead>
          <tbody>
            <tr><th scope="row">税引前の利益</th><td /><td /><td className="num">{num(t.pretax)}</td></tr>
            {t.adjustments.map((x) => <tr key={x.label}><th scope="row">{x.label}</th><td /><td /><td className="num">{num(x.amount)}</td></tr>)}
            <tr className="is-strong"><th scope="row">所得</th><td /><td /><td className="num">{num(t.income)}</td></tr>
            {t.lines.map((l) => <tr key={l.label}><th scope="row">{l.label}</th><td className="num">{l.base ? num(l.base) : ''}</td><td className="num">{l.rate}</td><td className="num">{num(l.amount)}</td></tr>)}
            <tr className="is-strong"><th scope="row">合計</th><td /><td /><td className="num">{num(t.total)}</td></tr>
          </tbody>
        </table></div>
      )}
      {t.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
    </>
  );
}
