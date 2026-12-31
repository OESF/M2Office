/**
 * @file ブリーフの本文。項目ごとに枠で区切り、見出しに印（アイコン）、行の先頭にラベルを付けて出す（仕様書 第9.5.5.1.5節、ADR-0213）。
 *
 * ブリーフの画面・通知・秘書のキャンバスで同じ見た目にする。前に届いたブリーフも、見出しの名前から同じように分ける。
 */

import { useId } from 'react';
import { briefLineLabel, briefParts, type BriefPart, type BriefPartKind } from '@m2office/shared';
import { Markdown } from './help.js';
import { Icon, type IconName } from './nav.js';

/** 項目の種類ごとのアイコン。画面の左のメニューと同じものを使う。 */
const ICONS: Record<BriefPartKind, IconName> = {
  memo: 'pin', notice: 'notifications', weather: 'sun', calendar: 'calendar', todo: 'tasks', mail: 'mail', approval: 'approvals',
  inventory: 'inventory', deadline: 'schedules', inquiry: 'phone', subsidy: 'doc', sales: 'sheet', customer: 'users', project: 'clipboard', decision: 'scale',
  topic: 'research', news: 'book', event: 'place', contact: 'cards', web: 'report', learning: 'user', numbers: 'usage', other: 'briefing',
};

/** 項目の数がこれより多いとき、上に項目へ飛ぶ並びを出す。 */
const JUMP_FROM = 5;

/** 期限を過ぎたもの（赤いラベル）が、項目の中にあるか。 */
const hasLate = (p: BriefPart): boolean => p.body.split('\n').some((l) => briefLineLabel(l.replace(/^\s*[-*]\s+/, ''))?.tone === 'late');

/**
 * ブリーフの本文を出す。
 *
 * @param text 本文（Markdown）
 */
export function BriefBody({ text }: { text: string }) {
  const id = useId();
  const { lead, parts } = briefParts(text);
  if (parts.length === 0) return <div className="md"><Markdown text={text} lineBreaks labels answer /></div>;
  return (
    <div className="brief md">
      {lead && <div className="brief-lead"><Markdown text={lead} lineBreaks labels answer /></div>}
      {parts.length >= JUMP_FROM && (
        <nav className="brief-jump" aria-label="項目へ移動">
          {parts.map((p, i) => (
            <button key={i} type="button" className={hasLate(p) ? 'late' : undefined} title={hasLate(p) ? '期限を過ぎたものがあります' : undefined}
              onClick={() => document.getElementById(`${id}${i}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>
              <Icon name={ICONS[p.kind]} />{p.title}
            </button>
          ))}
        </nav>
      )}
      {parts.map((p, i) => (
        <section key={i} id={`${id}${i}`} className={`brief-part is-${p.kind}`}>
          <h2><Icon name={ICONS[p.kind]} />{p.title}</h2>
          {p.body && <Markdown text={p.body} lineBreaks labels answer />}
        </section>
      ))}
    </div>
  );
}
