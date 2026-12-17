/**
 * @file サイトのチャットの見た目の色（仕様書 第51.8.1節）。
 *
 * 既定では会社の見た目（第46章）の色をそのまま使い、チャットだけの上書き（主の色・角の丸み）があればそれを重ねる。
 * 文字と背景の明るさの差はここで確かめ、足りなければ近い色に寄せる（本文は 4.5 対 1 以上）。
 * お客様の端末が暗い表示のときのために、会社の見た目から暗い色の組も作る。
 */

import type { CompanyDesignTokens, SiteChatLook } from '@m2office/shared';
import { DEFAULT_DESIGN, fontName, mix, readableOn, toHex } from '../design/tokens.js';

/** ポップアップとボタンに使う色の組（すべて `#rrggbb`）。 */
export interface SiteChatColors {
  /** ボタン・見出しの帯・お客様の吹き出し。 */
  primary: string;
  /** 主の色の上の文字。 */
  onPrimary: string;
  /** ページの地。 */
  background: string;
  /** AI の吹き出し。 */
  surface: string;
  /** 本文（AI の吹き出しの上でも読める色）。 */
  text: string;
  /** 薄い文字（注・残りの回数）。 */
  muted: string;
  /** 案内のリンク。 */
  link: string;
  border: string;
}

/** ポップアップの見た目。 */
export interface SiteChatPalette {
  light: SiteChatColors;
  dark: SiteChatColors;
  /** 角の丸み（px。0〜24）。 */
  radius: number;
  /** 本文の書体の名前（CSS に入れても崩れない文字だけ。端末に無ければ端末の書体）。 */
  font: string;
}

/** 明るい色の組。文字の色は、載る面との差が足りるまで寄せる。 */
function lightColors(base: CompanyDesignTokens['colors'], primary: string): SiteChatColors {
  const background = toHex(base.background) ?? '#ffffff';
  const surface = toHex(base.surface) ?? '#f5f7f9';
  // 本文は地と吹き出しの両方に載る。暗いほうの面で確かめてから、もう一方でも確かめる
  const text = readableOn(readableOn(toHex(base.text) ?? '#1d2733', surface).color, background).color;
  return {
    primary,
    onPrimary: readableOn(toHex(base.onPrimary) ?? '#ffffff', primary).color,
    background, surface, text,
    muted: readableOn(toHex(base.muted) ?? '#5f6b76', background).color,
    link: readableOn(toHex(base.link) ?? primary, surface).color,
    border: toHex(base.border) ?? '#d8dee2',
  };
}

/** 暗い色の組（主の色の色みを残した暗い地に、明るい文字）。 */
function darkColors(base: CompanyDesignTokens['colors'], primary: string): SiteChatColors {
  const background = mix(primary, '#000000', 0.86);
  const surface = mix(primary, '#000000', 0.74);
  const text = readableOn('#eef1f4', surface).color;
  return {
    primary,
    onPrimary: readableOn(toHex(base.onPrimary) ?? '#ffffff', primary).color,
    background, surface, text,
    muted: readableOn('#aab3bc', background).color,
    link: readableOn(mix(toHex(base.link) ?? primary, '#ffffff', 0.45), surface).color,
    border: mix(primary, '#000000', 0.6),
  };
}

/**
 * 会社の見た目とチャットだけの上書きから、ポップアップの色を決める。
 *
 * @param tokens 会社の見た目（まだ無ければ `null`。M2Office の既定の色を使う）
 * @param look チャットだけの上書き（空なら会社の見た目のまま）
 */
export function siteChatPalette(tokens: CompanyDesignTokens | null, look: SiteChatLook): SiteChatPalette {
  const base = tokens ?? DEFAULT_DESIGN;
  const primary = toHex(look.primary) ?? toHex(base.colors.primary) ?? DEFAULT_DESIGN.colors.primary;
  const radius = typeof look.radius === 'number' && Number.isFinite(look.radius) ? look.radius : base.shape.radiusLarge;
  return {
    light: lightColors(base.colors, primary),
    dark: darkColors(base.colors, primary),
    radius: Math.max(0, Math.min(24, Math.round(radius))),
    font: fontName(base.typography.bodyJa, ''),
  };
}
