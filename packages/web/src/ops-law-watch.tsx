/**
 * @file マスター管理画面の「制度の見張り」（仕様書 第59章、ADR-0178）。「法令の表」の画面の上に出す。
 *
 * 初めから並べるのは「確かめる」と「対応待ち」だけ。種類ごとに、次にすることのボタンを 1 つだけ目立たせる（第59.12.1節）。
 * 給与の表（第59.12.5節）は、公式のファイルから作った案を、確かめと前の版との違いと並べて見せ、見比べた人が入れる。
 * 見つけた変更を、元の文の抜き書きと公式のページの URL と並べて見せる。表に入れるのは、公式のページを開いて見比べた人だけ。
 * 読めなかった見る先・読み分けられなかった行・AI が関係ないとした行も隠さない（黙って見落とさないため）。
 */

import { useCallback, useEffect, useState } from 'react';
import { LAW_AREA_LABELS, LAW_KIND_LABELS, LAW_STAGE_LABELS, LAW_STATUS_LABELS, TAX_CATEGORY_LABELS } from '@m2office/shared';
import { copyText } from './clipboard.js';
import { LawBulletins } from './ops-law-bulletins.js';
import { opsApi, type LawEntryView, type LawWatchView } from './ops-api.js';
import { ResultNote } from './save.js';

type Change = LawWatchView['changes'][number];

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'まだ');
const NEXT_LABELS = { found: '公開済み', missing: '次の版は見つかりません', unreadable: '次の版の置き場を読めません', unchecked: '次の版はまだ見ていません' } as const;
const ARTICLES_SHOWN = 12;
const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const Out = ({ url, children }: { url: string; children: React.ReactNode }) => <a href={url} target="_blank" rel="noreferrer">{children}</a>;

/**
 * 制度の見張りの枠。
 *
 * @param edit 動かす・処理することができるか（運営管理者）
 * @param onReflected 税率の表に入れたとき（下の表を読み直す）
 */
export function LawWatchCard({ edit, onReflected }: { edit: boolean; onReflected: () => void }) {
  const [v, setV] = useState<LawWatchView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const load = useCallback(() => opsApi.lawWatch().then(setV).catch((e) => setError(errText(e, '制度の見張りを読み込めませんでした'))), []);
  useEffect(() => { void load(); }, [load]);
  // 見回っている間は、終わりを待って読み直す
  const running = v?.running ?? false;
  useEffect(() => {
    if (!running) return undefined;
    const t = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(t);
  }, [running, load]);
  const act = async (fn: () => Promise<string | null>, fallback: string) => {
    setError(null); setNotice(null);
    try { setNotice(await fn()); await load(); } catch (e) { setError(errText(e, fallback)); }
  };
  if (!v) return error ? <div className="card"><h3>制度の見張り</h3><p className="error">{error}</p></div> : null;
  const opened = v.changes.filter((c) => c.status === 'open');
  // AI が関わらないと見立てたものは、まとめて片付けられるように分ける
  const clear = opened.filter((c) => c.triage?.clear);
  const open = opened.filter((c) => !c.triage?.clear).sort((a, b) => Number(b.urgent) - Number(a.urgent) || Number(b.taxCheck.length > 0) - Number(a.taxCheck.length > 0));
  const dev = v.changes.filter((c) => c.status === 'dev');
  const done = v.changes.filter((c) => c.status !== 'open' && c.status !== 'dev');
  const entryOf = (c: Change) => v.entries.find((e) => e.state !== 'withdrawn' && e.changeSource === c.sourceId) ?? null;
  const entered = v.entries.filter((e) => e.state === 'active' || e.state === 'withdrawn');
  const shown = all ? open : open.slice(0, 10);
  const broken = v.sources.filter((s) => s.fails > 0);
  const waiting = v.sources.filter((s) => s.pending.length > 0);
  const stale = v.tables.filter((t) => t.state !== 'ok');
  const fields = [...new Set(v.sources.map((s) => s.field))];
  return (
    <div className="card law-watch">
      <h3>制度の見張り</h3>
      <div className="row wrap">
        {edit && <button className="btn small" disabled={running} onClick={() => void act(async () => { await opsApi.runLawWatch(); return null; }, '始められませんでした')}>{running ? '見回っています…' : '今すぐ見る'}</button>}
        <span className="small muted">
          前の見回り: {when(v.lastRun?.startedAt ?? null)}
          {v.lastRun?.finishedAt && `（新しい変更 ${v.lastRun.found} 件）`}
          {!v.scheduled && '・定時の見回りは止めてあります'}
        </span>
      </div>
      <p className="small">確かめるもの {open.length} 件・対応待ち {dev.length} 件・AI が関わらないと見たもの {clear.length} 件{v.lastRun?.finishedAt && `・見る先 ${v.lastRun.read + v.lastRun.failed} か所のうち ${v.lastRun.read} か所を見ました`}</p>
      {error && <p className="error">{error}</p>}
      <ResultNote note={notice} small />

      {stale.length > 0 && (
        <div>
          <strong>更新待ちの表</strong>
          <ul>{stale.map((t) => {
            const n = v.next.find((x) => x.id === t.id);
            return (
              <li key={t.id}>
                {t.label} <span className={`badge ${t.state === 'late' ? 'danger' : 'warn'}`}>{t.state === 'late' ? '時期を過ぎています' : `${t.dueOn} まで`}</span>
                {n && <span className="small muted"> <Out url={n.url}>{NEXT_LABELS[n.state]}</Out>{n.error && `（${n.error}）`}</span>}
              </li>
            );
          })}</ul>
        </div>
      )}
      {v.ahead.length > 0 && (
        <details>
          <summary>これから 3 か月で変わるもの {v.ahead.length} 件</summary>
          <ul>{v.ahead.map((a, i) => <li key={i}>{a.on} {a.label}</li>)}</ul>
        </details>
      )}
      {broken.length > 0 && (
        <div>
          <strong>読めなかった見る先</strong>
          <ul>{broken.map((s) => <li key={s.id}><Out url={s.url}>{s.label}</Out>（続けて {s.fails} 回）<span className="small muted"> {s.error}</span></li>)}</ul>
        </div>
      )}
      {waiting.map((s) => (
        <div key={s.id}>
          <strong>{s.label}: まだ読み分けていない行 {s.pending.length} 件</strong>
          <p className="small muted">{s.note}</p>
          <ul>{s.pending.slice(0, 20).map((p, i) => <li key={i}>{p.url ? <Out url={p.url}>{p.text}</Out> : p.text}</li>)}</ul>
        </div>
      ))}

      <LawBulletins rows={v.bulletins} waits={dev.some((c) => c.gap && c.gap.state !== 'hidden')} edit={edit} act={act} />

      <strong>確かめるもの {open.length} 件</strong>
      {open.length === 0 && <p className="small muted">{v.lastRun?.finishedAt ? '手を付けるものはありません。' : 'まだ見回っていません。'}</p>}
      {shown.map((c) => <ChangeCard key={c.id} c={c} entry={entryOf(c)} edit={edit} act={act} onReflected={onReflected} />)}
      {!all && open.length > shown.length && <button className="btn ghost small" onClick={() => setAll(true)}>残り {open.length - shown.length} 件を表示</button>}

      {dev.length > 0 && <strong>対応待ち {dev.length} 件</strong>}
      {dev.map((c) => <ChangeCard key={c.id} c={c} entry={entryOf(c)} edit={edit} act={act} onReflected={onReflected} />)}

      {v.conflicts.length > 0 && (
        <div>
          <strong>本体の表と値が違う、画面から入れた表</strong>
          <p className="small">計算には本体の表を使っています。公式のページと見比べて、違うほうを直してください。</p>
          <ul>{v.conflicts.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      {entered.length > 0 && (
        <details>
          <summary>画面から入れた給与の表 {entered.length} 件</summary>
          {entered.map((e) => <EnteredTable key={e.id} e={e} edit={edit} act={act} />)}
        </details>
      )}

      {clear.length > 0 && (
        <details>
          <summary>AI が関わらないと見たもの {clear.length} 件</summary>
          {edit && <button className="btn small" onClick={() => void act(async () => `${(await opsApi.sweepLawChanges(clear.map((c) => c.id))).count} 件を片付けました`, '片付けられませんでした')}>まとめて片付ける</button>}
          <ul>{clear.map((c) => (
            <li key={c.id}>
              <Out url={c.url}>{headline(c)}</Out><span className="small"> {c.triage!.why}</span>
              {edit && <> <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'dev'); return '開発に回しました。「対応待ち」から指示文をコピーできます'; }, '変えられませんでした')}>開発に回す</button></>}
            </li>
          ))}</ul>
        </details>
      )}

      {done.length > 0 && (
        <details>
          <summary>処理した変更 {done.length} 件</summary>
          <ul>{done.map((c) => (
            <li key={c.id}>
              <Out url={c.url}>{headline(c)}</Out> <span className="badge">{LAW_STATUS_LABELS[c.status]}</span>
              <span className="small muted"> {c.statusNote}（{c.handledBy}・{when(c.handledAt)}）</span>
              {edit && <> <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'open'); return null; }, '戻せませんでした')}>戻す</button>{c.status === 'done' && c.tellable && <> <Tell c={c} act={act} /></>}</>}
            </li>
          ))}</ul>
        </details>
      )}
      {(v.lastRun?.skipped.length ?? 0) > 0 && (
        <details>
          <summary>前の見回りで、関係がないとした行 {v.lastRun!.skipped.length} 件</summary>
          <ul>{v.lastRun!.skipped.map((s, i) => <li key={i}>{s.url ? <Out url={s.url}>{s.text}</Out> : s.text}</li>)}</ul>
        </details>
      )}
      <details>
        <summary>法令の表の様子 {v.tables.length} 件</summary>
        <ul>{v.tables.map((t) => <li key={t.label}>{t.source ? <Out url={t.source}>{t.label}</Out> : t.label}<span className="small muted"> {t.version}・{t.from} から・{t.checkedOn} に確認</span></li>)}</ul>
      </details>
      <details>
        <summary>見る先 {v.sources.length} か所</summary>
        {fields.map((f) => (
          <div key={f}>
            <strong className="small">{f}</strong>
            <ul>{v.sources.filter((s) => s.field === f).map((s) => <li key={s.id}><Out url={s.url}>{s.label}</Out><span className="small muted"> {when(s.lastOkAt)}</span></li>)}</ul>
          </div>
        ))}
      </details>
    </div>
  );
}

/** 変更の呼び方。法令の改正と読めなかったページは、AI の説明ではなく元の題名にする。 */
const headline = (c: Change) => (c.kind === 'law' || c.kind === 'unread' ? c.title : c.what || c.title);

type Act = (fn: () => Promise<string | null>, fallback: string) => Promise<void>;
const CHECK_LABELS = { ok: ['ok', '合格'], warn: ['warn', '確かめる'], ng: ['danger', '不合格'] } as const;

/** 給与の表の案（第59.12.5節）。確かめ・前の版との違い・公式のファイルを並べ、見比べた人だけが入れられる。 */
function TableEntry({ e, edit, act }: { e: LawEntryView; edit: boolean; act: Act }) {
  const [checked, setChecked] = useState(false);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  // 案が作り直されたら、見比べた印を外す
  useEffect(() => { setChecked(false); setSeen(new Set()); }, [e.valueHash, e.state]);
  if (e.error) return <p className="small"><span className="badge warn">表の案を作れません</span> {e.error}</p>;
  const wait = e.state === 'waiting';
  const all = checked && e.eyes.every((x) => seen.has(x.id));
  const order = { ng: 0, warn: 1, ok: 2 } as const;
  const flip = (id: string) => setSeen((cur) => { const next = new Set(cur); if (!next.delete(id)) next.add(id); return next; });
  return (
    <div className="law-entry">
      <p><strong>{e.version}</strong>{wait && <> <span className="badge warn">もう 1 人の確かめ待ち</span><span className="small muted"> {e.enteredBy}が {when(e.enteredAt)} に入れました</span></>}</p>
      <ul className="small">{[...e.checks].sort((a, b) => order[a.state] - order[b.state]).map((k, i) => (
        <li key={i}><span className={`badge ${CHECK_LABELS[k.state][0]}`}>{CHECK_LABELS[k.state][1]}</span> {k.label}: {k.detail}</li>
      ))}</ul>
      <p className="small">前の版から変わったところ {e.changed.count.toLocaleString('ja-JP')} か所（{e.changed.of.toLocaleString('ja-JP')} か所のうち）{e.changed.count > e.diff.length && `。大きいものから ${e.diff.length} か所`}</p>
      {e.diff.length > 0 && (
        <div className="table-scroll"><table className="table law-table">
          <thead><tr><th>ところ</th><th>前</th><th>新しい表</th></tr></thead>
          <tbody>{e.diff.map((d) => <tr key={d.label}><td>{d.label}{d.big && <> <span className="badge warn">大きな変化</span></>}</td><td>{d.before}</td><td>{d.after}</td></tr>)}</tbody>
        </table></div>
      )}
      <p className="small">見比べる公式のページ: <Out url={e.source}>公開のページ</Out>{e.files.map((f) => <span key={f.sha256}>・<Out url={f.url}>{f.name}</Out></span>)}</p>
      {edit && (e.ready || wait) && (!wait || e.confirmable) && (
        <>
          {e.eyes.length > 0 && (
            <div className="law-eyes small">{e.eyes.map((x) => (
              <label key={x.id} className="check"><input type="checkbox" checked={seen.has(x.id)} onChange={() => flip(x.id)} /> {x.label} <strong>{x.value}</strong></label>
            ))}</div>
          )}
          <label className="check small"><input type="checkbox" checked={checked} onChange={(ev) => setChecked(ev.target.checked)} /> 公式のページを開いて、数と日付を見比べました</label>
        </>
      )}
      {edit && (e.ready || wait) && (
        <div className="row wrap">
          {!wait && <button className="btn small" disabled={!all} onClick={() => void act(async () => ((await opsApi.enterLawTable(e.id, e.valueHash, [...seen])).waiting ? '入れました。もう 1 人の運営管理者が確かめると、計算に使い始めます' : '表に入れました。1 分ほどで、全社の給与の計算に使い始めます'), '表に入れられませんでした')}>表に入れる</button>}
          {wait && e.confirmable && <button className="btn small" disabled={!all} onClick={() => void act(async () => { await opsApi.confirmLawTable(e.id, [...seen]); return '確かめました。1 分ほどで、全社の給与の計算に使い始めます'; }, '確かめられませんでした')}>確かめて使い始める</button>}
          {wait && <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.sendBackLawTable(e.id); return null; }, '戻せませんでした')}>案に戻す</button>}
        </div>
      )}
    </div>
  );
}

/** 画面から入れた表 1 つ（使っているものと、取り下げたもの）。 */
function EnteredTable({ e, edit, act }: { e: LawEntryView; edit: boolean; act: Act }) {
  /** 取り下げを始めたとき、その表で確定した給与のある会社の数。 */
  const [companies, setCompanies] = useState<number | null>(null);
  const [why, setWhy] = useState('');
  const save = async () => {
    const f = await opsApi.exportLawTable(e.id);
    const url = URL.createObjectURL(new Blob([f.text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = f.name; a.click();
    URL.revokeObjectURL(url);
    return null;
  };
  return (
    <div className="law-change">
      <p><Out url={e.source}>{e.version}</Out> <span className={`badge ${e.state === 'active' ? 'ok' : ''}`}>{e.state === 'active' ? '計算に使用中' : '取り下げ'}</span></p>
      <p className="small muted">{e.effectiveOn} から・{e.enteredBy}が {when(e.enteredAt)} に入れました{e.confirmedBy && `・${e.confirmedBy}が ${when(e.confirmedAt)} に確かめました`}{e.withdrawnBy && `・${e.withdrawnBy}が ${when(e.withdrawnAt)} に取り下げました（${e.note}）`}</p>
      {edit && e.state === 'active' && companies === null && (
        <div className="row wrap">
          <button className="btn ghost small" onClick={() => void act(save, '書き出せませんでした')}>書き出す</button>
          <button className="btn ghost small" onClick={() => void act(async () => { setCompanies((await opsApi.lawTableUsage(e.id)).companies); return null; }, '確かめられませんでした')}>取り下げる</button>
        </div>
      )}
      {companies !== null && e.state === 'active' && (
        <>
          <p className="small">{companies > 0 ? `この表で確定した給与が ${companies} 社にあります。確定した給与は変えず、その会社の人事の担当に知らせます。` : 'この表で確定した給与はありません。'}</p>
          <div className="row wrap">
            <input value={why} placeholder="取り下げるわけ" aria-label="取り下げるわけ" onChange={(ev) => setWhy(ev.target.value)} />
            <button className="btn danger small" disabled={!why.trim()} onClick={() => void act(async () => { const r = await opsApi.withdrawLawTable(e.id, why); return `取り下げました${r.notified ? `（${r.notified} 人に知らせました）` : ''}`; }, '取り下げられませんでした')}>取り下げる</button>
            <button className="btn ghost small" onClick={() => setCompanies(null)}>キャンセル</button>
          </div>
        </>
      )}
    </div>
  );
}

/** 会社に知らせる文を作るボタン（第59.12.7節）。AI が公式のページを読むので、少し時間がかかる。 */
function Tell({ c, act }: { c: Change; act: Act }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn ghost small" disabled={busy} onClick={() => {
      setBusy(true);
      void act(async () => { await opsApi.draftLawBulletin(c.id); return '「会社に知らせる文」に案を作りました'; }, '文を作れませんでした').finally(() => setBusy(false));
    }}>{busy ? '作っています…' : '会社に知らせる文を作る'}</button>
  );
}

/** 見つけた変更 1 件。 */
function ChangeCard({ c, entry, edit, act, onReflected }: { c: Change; entry: LawEntryView | null; edit: boolean; act: Act; onReflected: () => void }) {
  const [checked, setChecked] = useState(false);
  /** わけを書いて決めるところ（関係なし・対応した）。 */
  const [ask, setAsk] = useState<'ignored' | 'done' | null>(null);
  const [why, setWhy] = useState('');
  const rows = c.taxCheck.filter((x) => x.state !== 'done');
  const planned = c.stage !== 'promulgated' && c.stage !== 'effective';
  // 次にすることを 1 つだけ目立たせる。直すものは「開発に回す」、読むだけのものは「読んだ」
  const reads = c.kind === 'notice' || ((c.kind === 'law' || c.kind === 'unread') && c.triage?.verdict !== 'relevant');
  const needsWhy = c.status === 'dev' || c.kind === 'numbers' || c.kind === 'build';
  const articles = c.triage?.articles ?? [];
  const titled = c.kind === 'law' || c.kind === 'unread';
  const period = c.from ? `${c.from} から${c.to ? ` ${c.to} まで` : ''}` : c.to ? `${c.to} まで` : '';
  return (
    <div className="law-change">
      <div className="law-meta small">
        {c.urgent && <span className="badge danger">急ぎ</span>}
        <span className={`badge ${c.kind === 'build' || c.kind === 'unread' ? 'warn' : ''}`}>{LAW_KIND_LABELS[c.kind]}</span>
        {c.stage && <span className={`badge ${c.stage === 'plan' ? 'warn' : ''}`}>{LAW_STAGE_LABELS[c.stage]}</span>}
        {period && <span>{period}</span>}
        {c.areas.map((a) => <span key={a} className="badge">{LAW_AREA_LABELS[a]}</span>)}
        {c.publishedOn && <span className="muted">{c.publishedOn} の発表</span>}
      </div>
      <p><strong>{headline(c)}</strong></p>
      {titled && <p className="small">{c.what}</p>}
      {c.triage?.why && <p className="small">AI の見立て: {c.triage.why}{c.triage.hold && <span className="muted">（{c.triage.hold}）</span>}</p>}
      {articles.length > 0 && (
        <details className="small">
          <summary>変わった条 {articles.length} か所: {articles.slice(0, 3).map((a) => `${a.law} ${a.article}`).join('・')}{articles.length > 3 && ' ほか'}</summary>
          <ul>{articles.slice(0, ARTICLES_SHOWN).map((a, i) => <li key={i}>{a.law} {a.article}{a.change === 'new' ? '（新しい）' : a.change === 'deleted' ? '（削られた）' : ''}</li>)}{articles.length > ARTICLES_SHOWN && <li>ほか {articles.length - ARTICLES_SHOWN} か所</li>}</ul>
        </details>
      )}
      {c.gap && (
        <p className="small">
          {c.gap.state === 'shown' ? <><span className="badge warn">会社の画面に表示中</span> {c.gap.areas.map((a) => LAW_AREA_LABELS[a]).join('・')}</>
            : c.gap.state === 'later' ? `直した版が入らなければ、${c.gap.from} から会社の画面に出ます（${c.gap.areas.map((a) => LAW_AREA_LABELS[a]).join('・')}）`
              : c.gap.state === 'ended' ? '期間が終わったので、会社の画面には出していません' : `会社の画面には出ません: ${c.gap.why}`}
        </p>
      )}
      {c.audience && <p className="small">関わるのは: {c.audience}</p>}
      {c.boundary && <p className="small">{c.kind === 'law' ? '施行日: ' : '境の扱い: '}{c.boundary}</p>}
      {(c.quote || c.triage?.quote) && <blockquote className="small">{c.quote || c.triage!.quote}</blockquote>}
      {c.unverified.length > 0 && <p className="small"><span className="badge warn">元の文で確かめられなかったところ</span> {c.unverified.join('・')}</p>}
      <p className="small"><Out url={c.url}>公式のページを開く{!titled && `（${c.title}）`}</Out></p>
      {c.also.length > 0 && (
        <details className="small"><summary>同じ変更のほかのページ {c.also.length} 件</summary><ul>{c.also.map((a, i) => <li key={i}><Out url={a.url}>{a.title}</Out></li>)}</ul></details>
      )}
      {c.tellNote && <p className="small">会社に知らせる文: {c.tellNote}</p>}
      {c.ruleParts.length > 0 && (
        <details className="small"><summary>この法令を挙げている、会社の決まりの部品 {c.ruleParts.length} 個</summary><ul>{c.ruleParts.map((p) => <li key={p.id}>{p.label} <code>{p.id}</code></li>)}</ul></details>
      )}
      {c.taxCheck.length > 0 && (
        <div className="table-scroll"><table className="table law-table">
          <thead><tr><th>区分</th><th>いま</th><th>案</th><th>始まり</th><th>終わり</th><th>表に</th></tr></thead>
          <tbody>{c.taxCheck.map((x, i) => (
            <tr key={i}>
              <td>{TAX_CATEGORY_LABELS[x.row.category]}</td><td>{x.before === null ? '—' : `${x.before}%`}</td><td>{x.row.rate}%</td><td>{x.row.from}</td><td>{x.row.to ?? '—'}</td>
              <td>{x.state === 'done' ? '入っています' : x.state === 'planned' ? '予定で入っています' : 'まだありません'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {entry && <TableEntry e={entry} edit={edit} act={act} />}
      {edit && (
        <>
          {rows.length > 0 && (
            <div className="row wrap">
              <label className="check small"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> 公式のページを開いて、数と日付を見比べました</label>
              <button className="btn small" disabled={!checked} onClick={() => void act(async () => {
                const r = await opsApi.reflectLawChange(c.id);
                onReflected();
                return r.planned ? '税率の表に「予定」で入れました。決まったら下の表で確定してください。' : `税率の表に入れました${r.notified ? `（${r.notified} 人の管理者に知らせました）` : ''}`;
              }, '表に入れられませんでした')}>{planned ? '税率の表に予定で入れる' : '税率の表に入れる'}</button>
            </div>
          )}
          {ask === null ? (
            <div className="row wrap">
              {c.status === 'dev' ? (
                <>
                  <button className="btn small" onClick={() => void act(async () => { if (!(await copyText(c.dev?.text ?? ''))) throw new Error('コピーできませんでした'); return '指示文をコピーしました'; }, 'コピーできませんでした')}>指示文をコピー</button>
                  {c.dev?.issueUrl && <a className="btn ghost small" href={c.dev.issueUrl} target="_blank" rel="noreferrer">GitHub の Issue に書く</a>}
                </>
              ) : (
                <>
                  {reads && <button className="btn small" onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'done', '読んだ'); return null; }, '変えられませんでした')}>読んだ</button>}
                  <button className={`btn small ${reads || rows.length > 0 || (entry && (entry.ready || entry.state === 'waiting')) ? 'ghost' : ''}`} onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'dev'); return '開発に回しました。「対応待ち」から指示文をコピーできます'; }, '変えられませんでした')}>開発に回す</button>
                </>
              )}
              {needsWhy && <button className="btn ghost small" onClick={() => { setWhy(''); setAsk('done'); }}>対応した</button>}
              {c.tellable && <Tell c={c} act={act} />}
              {c.status === 'dev' ? <button className="btn ghost small" onClick={() => void act(async () => { await opsApi.setLawChange(c.id, 'open'); return null; }, '戻せませんでした')}>戻す</button>
                : <button className="btn ghost small" onClick={() => { setWhy(''); setAsk('ignored'); }}>関係なし</button>}
            </div>
          ) : (
            <div className="row wrap">
              <input value={why} placeholder={ask === 'done' ? '何で対応したか' : '関係なしとしたわけ'} aria-label={ask === 'done' ? '何で対応したか' : '関係なしとしたわけ'} onChange={(e) => setWhy(e.target.value)} />
              <button className="btn small" disabled={!why.trim()} onClick={() => void act(async () => { await opsApi.setLawChange(c.id, ask, why); return null; }, '変えられませんでした')}>決める</button>
              <button className="btn ghost small" onClick={() => setAsk(null)}>キャンセル</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
