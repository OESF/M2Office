/**
 * @file 管理者ページ「業務と承認 › 効果の推計」（仕様書 第6.7.12節）。業務ごとに、手でしていたことと、
 * 「手作業なら何分 → M2Office なら何分」を並べて見せ、会社の実態に合わせて直す。差が、ダッシュボードの推計の削減時間になる。
 */

import { useEffect, useMemo, useState } from 'react';
import type { TenantSettings } from '@m2office/shared';
import { api, type EffectCatalogItem } from './api.js';
import { SaveButton } from './save.js';

type Pair = { before: string; after: string };
type Values = Record<string, Pair>;

const text = (n: number | null) => (n === null ? '' : String(n));
const initial = (items: EffectCatalogItem[]): Values =>
  Object.fromEntries(items.map((a) => [a.id, { before: text(a.effect.before), after: text(a.effect.after) }]));
/** 2 つの数がそろっていれば数にする。 */
const numbers = (p: Pair | undefined) => (p && p.before.trim() !== '' && p.after.trim() !== '' ? { before: Number(p.before), after: Number(p.after) } : null);
const shown = (minutes: number) => (Math.round(minutes * 10) / 10).toLocaleString('ja-JP');

/** 分野ごとにまとめる（出てきた順）。 */
function byArea(items: EffectCatalogItem[]): [string, EffectCatalogItem[]][] {
  const out = new Map<string, EffectCatalogItem[]>();
  for (const a of items) out.set(a.area, [...(out.get(a.area) ?? []), a]);
  return [...out];
}

/** 「効果の推計」の画面。 */
export function EffectSettingsPage({ catalog, onSaved }: { catalog: EffectCatalogItem[]; onSaved: () => Promise<void> | void }) {
  const saved = useMemo(() => initial(catalog), [catalog]);
  const [values, setValues] = useState<Values>(saved);
  useEffect(() => setValues(saved), [saved]);

  const within = catalog.filter((a) => a.effect.within);
  const counted = catalog.filter((a) => !a.effect.within);
  // 作った人も会社も時間を決めていないクルーは、推計に入っていないことが分かるように先に出す
  const unset = counted.filter((a) => a.effect.before === null);
  const set = (id: string, p: Partial<Pair>) => setValues((v) => ({ ...v, [id]: { ...v[id]!, ...p } }));
  const half = counted.some((a) => { const p = values[a.id]; return !!p && (p.before.trim() === '') !== (p.after.trim() === ''); });
  const longer = counted.some((a) => { const n = numbers(values[a.id]); return !!n && n.after > n.before; });

  const save = async () => {
    // 公式と同じ値は残さない（公式の値を見直したときに、付いていけるように）
    const works: NonNullable<TenantSettings['effect']['works']> = {};
    for (const a of counted) {
      const n = numbers(values[a.id]);
      if (n && !(a.effect.official && n.before === a.effect.official.before && n.after === a.effect.official.after)) works[a.id] = n;
    }
    await api.admin.saveSettings('effect', { minutesPerRun: {}, works });
    await onSaved();
  };

  const group = (title: string, items: EffectCatalogItem[]) => (
    <section key={title} className="effect-group">
      <h3>{title}</h3>
      <ul>{items.map((a) => <Row key={a.id} item={a} value={values[a.id] ?? { before: '', after: '' }} onChange={(p) => set(a.id, p)} />)}</ul>
    </section>
  );

  return (
    <div className="card effect-settings">
      {unset.length > 0 && group('時間が決まっていないクルー（推計に入っていません）', unset)}
      {byArea(counted.filter((a) => !unset.includes(a))).map(([area, items]) => group(area, items))}
      {within.length > 0 && (
        <details>
          <summary>時間を数えない業務（{within.length}）</summary>
          <ul className="effect-within">{within.map((a) => <li key={a.id}><strong>{a.name}</strong><span className="muted small">{a.effect.within}</span></li>)}</ul>
        </details>
      )}
      {half && <p className="error small">「手作業なら」と「M2Office なら」は、両方入れてください</p>}
      {longer && <p className="error small">「M2Office なら」が「手作業なら」より長い業務があります</p>}
      <div className="effect-save">
        <SaveButton value={values} saved={saved} run={save} disabled={half || longer} />
        <span className="muted small">変えた時間は、これから終わる業務に使います</span>
      </div>
    </div>
  );
}

function Row({ item, value, onChange }: { item: EffectCatalogItem; value: Pair; onChange: (p: Partial<Pair>) => void }) {
  const n = numbers(value);
  const official = item.effect.official;
  const changed = !!official && (!n || n.before !== official.before || n.after !== official.after);
  return (
    <li className="effect-row">
      <div className="effect-work">
        <strong>{item.name}</strong>
        <span className="muted small">{item.effect.work}</span>
        {changed && official && (
          <button type="button" className="link small" onClick={() => onChange({ before: String(official.before), after: String(official.after) })}>
            既定（{official.before} 分 → {official.after} 分）に戻す</button>
        )}
      </div>
      <div className="effect-times">
        <label>手作業なら
          <input className="num-input" type="number" min={0} max={6000} step="any" value={value.before} aria-label={`${item.name}: 手作業なら何分か`}
            onChange={(e) => onChange({ before: e.target.value })} /> 分</label>
        <span className="effect-arrow" aria-hidden="true">→</span>
        <label title="頼む・確かめる・直すのに、人がかける時間">M2Office なら
          <input className="num-input" type="number" min={0} max={6000} step="any" value={value.after} aria-label={`${item.name}: M2Office なら何分か`}
            onChange={(e) => onChange({ after: e.target.value })} /> 分</label>
        <span className="effect-gain">{n && n.before > n.after ? <><strong>{shown(n.before - n.after)}</strong> 分短縮</> : '—'}</span>
      </div>
    </li>
  );
}
