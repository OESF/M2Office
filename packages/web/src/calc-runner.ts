/**
 * @file 閉じた箱の計算を、外と通信できない囲いの中で動かす（仕様書 第50.19.8節、不変則 I-7）。
 *
 * 計算は `<iframe sandbox="allow-scripts">`（同じ出どころにしない・画面の移動・別の窓・送信・ダイアログを許さない）の中で、
 * 1 回ごとに別の作業の筋（Worker）で動く。囲いの文書は API が外と通信できない見出し（CSP）を付けて返す。
 * 受け渡しは postMessage だけ。返ってきた答えは宣言の出す値と照らし、宣言に無い鍵・数でない数・長すぎる文字は受け取らない。
 * 使う前に、見本を囲いの中で通す（ページを開いている間は、同じ中身なら 1 回だけ）。
 */

import { api, type ExtApp, type ExtCalc, type ExtCalcFailure } from './api.js';

/** 1 回の計算を待つ長さ（囲いの中では 2 秒で止める。受け渡しの分だけ長く待つ）。 */
const RUN_WAIT_MS = 3000;
/** 囲いの文書が読み込まれるのを待つ長さ。 */
const LOAD_WAIT_MS = 10_000;
/** 文字の答えの長さの上限。 */
const TEXT_MAX = 1000;

/** 計算の答え。 */
export type CalcResult = { ok: true; output: Record<string, number | string | null> } | {
  ok: false; error: string; timeout?: boolean;
  /** 囲いを開けなかった（計算のせいではない。見本の結果として残さない）。 */
  unavailable?: boolean;
};

/** 囲い 1 つ。計算ごとに作り、要らなくなったら `dispose` する。 */
export class CalcSandbox {
  private frame: HTMLIFrameElement | null = null;
  private ready: Promise<void> | null = null;
  private seq = 0;
  private readonly waiting = new Map<number, (r: CalcResult) => void>();
  private readonly onMessage = (e: MessageEvent) => {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    const m = e.data as { m2oCalc?: boolean; id?: number; ok?: boolean; output?: unknown; error?: unknown; timeout?: boolean } | null;
    if (!m || m.m2oCalc !== true || typeof m.id !== 'number') return;
    const done = this.waiting.get(m.id);
    if (!done) return;
    this.waiting.delete(m.id);
    done(m.ok ? checkOutput(this.calc, m.output) : { ok: false, error: typeof m.error === 'string' ? m.error.slice(0, 300) : '計算が止まりました', ...(m.timeout ? { timeout: true } : {}) });
  };

  constructor(private readonly appId: string, private readonly calc: ExtCalc) {}

  /** 囲いを開く（開いていれば、そのまま）。 */
  private open(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const frame = document.createElement('iframe');
      // allow-same-origin を付けない（M2Office の画面・Cookie・API に触れさせない）
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('aria-hidden', 'true');
      frame.tabIndex = -1;
      frame.className = 'calc-frame';
      frame.src = api.extensionApps.calcFrameUrl(this.appId, this.calc.key);
      const timer = window.setTimeout(() => { cleanup(); reject(new Error('計算を始められませんでした')); }, LOAD_WAIT_MS);
      const onReady = (e: MessageEvent) => {
        if (e.source !== frame.contentWindow) return;
        const m = e.data as { m2oCalc?: boolean; ready?: boolean; hash?: string } | null;
        if (!m || m.m2oCalc !== true || m.ready !== true) return;
        cleanup();
        if (m.hash !== this.calc.hash) { reject(new Error('計算が新しくなりました。開き直してください')); return; }
        resolve();
      };
      const cleanup = () => { window.clearTimeout(timer); window.removeEventListener('message', onReady); };
      window.addEventListener('message', onReady);
      window.addEventListener('message', this.onMessage);
      this.frame = frame;
      document.body.appendChild(frame);
    });
    this.ready.catch(() => this.dispose());
    return this.ready;
  }

  /**
   * 計算する。
   *
   * @param input 入れる値（宣言に合わせて整えたもの）
   * @returns 答え。時間がかかりすぎたら囲いを捨てる（次は開き直す）
   */
  async run(input: Record<string, number | string | null>): Promise<CalcResult> {
    try {
      await this.open();
    } catch (err) {
      return { ok: false, error: (err as Error).message, unavailable: true };
    }
    const frame = this.frame;
    if (!frame?.contentWindow) return { ok: false, error: '計算を始められませんでした', unavailable: true };
    const id = ++this.seq;
    return new Promise<CalcResult>((resolve) => {
      const timer = window.setTimeout(() => {
        this.waiting.delete(id);
        this.dispose();
        resolve({ ok: false, error: '時間がかかりすぎて止めました', timeout: true });
      }, RUN_WAIT_MS);
      this.waiting.set(id, (r) => {
        window.clearTimeout(timer);
        if (!r.ok && r.timeout) this.dispose();
        resolve(r);
      });
      // 囲いは別の出どころ（opaque）なので、相手を決めずに送る。中身は入れる値だけ
      frame.contentWindow!.postMessage({ id, input }, '*');
    });
  }

  /** 囲いを捨てる。 */
  dispose(): void {
    window.removeEventListener('message', this.onMessage);
    this.frame?.remove();
    this.frame = null;
    this.ready = null;
    for (const done of this.waiting.values()) done({ ok: false, error: '計算を止めました' });
    this.waiting.clear();
  }
}

/** 返ってきた答えを宣言の出す値と照らす。 */
function checkOutput(calc: ExtCalc, raw: unknown): CalcResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '答えの形が違います（出す値のオブジェクトを返していません）' };
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !calc.outputs.some((x) => x.key === k));
  if (extra.length > 0) return { ok: false, error: `宣言に無い答え（${extra.slice(0, 3).join('・')}）を返しました` };
  const output: Record<string, number | string | null> = {};
  for (const x of calc.outputs) {
    const v = o[x.key];
    if (v === undefined || v === null) { output[x.key] = null; continue; }
    if (x.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, error: `「${x.name}」が数ではありません` };
      output[x.key] = v;
    } else {
      if (typeof v !== 'string') return { ok: false, error: `「${x.name}」が文字ではありません` };
      if (v.length > TEXT_MAX) return { ok: false, error: `「${x.name}」が長すぎます` };
      output[x.key] = v;
    }
  }
  return { ok: true, output };
}

/**
 * 入れる値を宣言に合わせて整える（API の normalizeCalcInput と同じ決まり）。
 *
 * @returns 整えた値か、問題
 */
export function normalizeInput(calc: ExtCalc, input: Record<string, unknown>): { ok: true; values: Record<string, number | string | null> } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const values: Record<string, number | string | null> = {};
  for (const x of calc.inputs) {
    const v = input[x.key];
    if (v === undefined || v === null || v === '') {
      if (x.required) problems.push(`「${x.name}」を入れてください`);
      values[x.key] = null;
      continue;
    }
    if (x.type === 'number') {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
      if (!Number.isFinite(n)) { problems.push(`「${x.name}」は数で入れてください`); continue; }
      if (x.min !== undefined && n < x.min) problems.push(`「${x.name}」は ${x.min} 以上です`);
      if (x.max !== undefined && n > x.max) problems.push(`「${x.name}」は ${x.max} 以下です`);
      values[x.key] = n;
    } else {
      const s = String(v);
      if (s.length > TEXT_MAX) { problems.push(`「${x.name}」は ${TEXT_MAX} 字までです`); continue; }
      if (x.type === 'choice' && !(x.choices ?? []).includes(s)) { problems.push(`「${x.name}」は選択肢から選んでください`); continue; }
      values[x.key] = s;
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, values };
}

/** 見本の答えと計算の答えが合うか（数は tolerance の幅まで。浮動小数のごくわずかなずれは許す）。 */
function matches(calc: ExtCalc, ex: ExtCalc['examples'][number], out: Record<string, number | string | null>): boolean {
  return Object.entries(ex.expect).every(([k, want]) => {
    const got = out[k];
    const o = calc.outputs.find((x) => x.key === k);
    if (o?.type === 'number' && typeof want === 'number') {
      if (typeof got !== 'number') return false;
      const tol = ex.tolerance?.[k] ?? 0;
      return Math.abs(got - want) <= tol + 1e-9 * Math.max(1, Math.abs(want));
    }
    return got === want;
  });
}

/** 見本を通した結果。 */
export type Verdict = { usable: true; unverified: boolean } | { usable: false; reason: string; failures: ExtCalcFailure[] };

const verdicts = new Map<string, Promise<Verdict>>();

/**
 * 見本を囲いの中で通す（ページを開いている間は、同じ中身なら 1 回だけ）。いまの中身でまだ結果が無ければ、結果をサーバーに残す。
 *
 * @remarks 見本の無い計算は「確かめられていない計算」として使える。サーバーが合わなかったとした計算は、通し直さず使えない
 */
export function verifyCalc(app: ExtApp, calc: ExtCalc): Promise<Verdict> {
  const key = `${app.id}:${calc.key}:${calc.hash}`;
  const known = verdicts.get(key);
  if (known) return known;
  const p = (async (): Promise<Verdict> => {
    if (calc.examples.length === 0) return { usable: true, unverified: true };
    if (calc.state === 'failed') return { usable: false, reason: '見本と合わないので使えません', failures: calc.failures ?? [] };
    const box = new CalcSandbox(app.id, calc);
    const failures: ExtCalcFailure[] = [];
    try {
      for (const [i, ex] of calc.examples.entries()) {
        const input = normalizeInput(calc, ex.input);
        if (!input.ok) { failures.push({ example: i + 1, expect: ex.expect, error: input.problems.join('・') }); continue; }
        const r = await box.run(input.values);
        // 囲いを開けないのは計算のせいではない。結果を残さず、あとで開き直せるようにする
        if (!r.ok && r.unavailable) { verdicts.delete(key); return { usable: false, reason: r.error, failures: [] }; }
        if (!r.ok) failures.push({ example: i + 1, expect: ex.expect, error: r.error });
        else if (!matches(calc, ex, r.output)) failures.push({ example: i + 1, expect: ex.expect, got: r.output });
      }
    } finally {
      box.dispose();
    }
    if (calc.state === 'checking') {
      await api.extensionApps.calcCheck(app.id, calc.key, { version: app.version, hash: calc.hash, passed: failures.length === 0, failures }).catch(() => undefined);
    }
    return failures.length === 0 ? { usable: true, unverified: false } : { usable: false, reason: '見本と合わないので使えません', failures };
  })();
  verdicts.set(key, p);
  return p;
}

/**
 * まだ見本を通していない計算を、後ろで通す（作った・直したあとに開いた画面が通す。第50.19.8節）。
 *
 * @returns このページで初めて通したものがあれば `true`（一覧を読み直す。同じ中身を何度も読み直さない）
 */
export async function verifyPending(apps: ExtApp[]): Promise<boolean> {
  const pending = apps.flatMap((a) => a.calcs.filter((c) => c.state === 'checking' && !verdicts.has(`${a.id}:${c.key}:${c.hash}`)).map((c) => ({ a, c })));
  for (const { a, c } of pending) await verifyCalc(a, c).catch(() => undefined);
  return pending.length > 0;
}

/** 数の答えを、出す値の桁と単位で文字にする。 */
export function outputText(o: ExtCalc['outputs'][number], v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return `${v.toLocaleString('ja-JP', { maximumFractionDigits: o.decimals ?? 6, minimumFractionDigits: o.decimals ?? 0 })}${o.unit ? ` ${o.unit}` : ''}`;
  return v;
}
