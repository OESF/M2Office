/**
 * @file スマホのページをホーム画面に置いたときの起動先・名前・アイコンを、いま開いているページに合わせる（仕様書 第6.1.1.3節）。
 *
 * 共通の manifest は起動先がトップのため、スマホのページ（在庫・会員・打刻・サイネージ・メモ）を開いている間は、
 * そのページの manifest・iPhone のアイコン・ホーム画面の短い名前に差し替える。
 * 読み込んだときだけでなく、画面の中で URL を書き換えたとき（ログインの後に元のページへ戻すときなど）にも合わせ直す。
 */

/** ホーム画面に置けるスマホのページと、ホーム画面の短い名前。 */
export const HOME_SCREEN_PAGES = {
  inventory: '在庫',
  members: '会員',
  punch: '打刻',
  signage: 'サイネージ',
  memo: 'メモ',
} as const;

/** ホーム画面に置けるスマホのページの名前。 */
export type HomeScreenPage = keyof typeof HOME_SCREEN_PAGES;

/** 共通のアイコンを作り直したら上げる数（ブラウザーが古いアイコンを覚えたままにしないため。index.html の ?v= とそろえる）。 */
const ICON_VERSION = 1;

/**
 * ページごとのアイコンを作り直したら上げる数（ページの manifest の中のアイコンの ?v= ともそろえる）。
 * 2: 印を右下から右上に移した（Android の Chrome が右下に Chrome の印を重ねるため。第 0.617.2 版）。
 */
const PAGE_ICON_VERSION = 2;

/**
 * 道からスマホのページを見分ける。ページの下の道（`/m/inventory/…`）は、そのページとはみなさない。
 *
 * @example homeScreenPageOf('/m/memo') // → 'memo'
 * @example homeScreenPageOf('/m/signage/pair') // → null（1 回きりの組み合わせの操作）
 */
export function homeScreenPageOf(pathname: string): HomeScreenPage | null {
  const m = /^\/m\/([a-z]+)\/?$/.exec(pathname);
  const page = m?.[1];
  return page && Object.hasOwn(HOME_SCREEN_PAGES, page) ? (page as HomeScreenPage) : null;
}

/** `rel` の `link` を探し、無ければ作る。 */
function linkOf(rel: string): HTMLLinkElement {
  const found = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (found) return found;
  const link = document.createElement('link');
  link.rel = rel;
  document.head.appendChild(link);
  return link;
}

/**
 * いまの道に合わせて、manifest・iPhone のアイコン・ホーム画面の名前を差し替える。スマホのページでなければ共通のものに戻す。
 *
 * @remarks
 * 同じ値なら書き換えない（ブラウザーに manifest を読み直させないため）。
 */
export function applyHomeScreen(pathname: string = location.pathname): void {
  const page = homeScreenPageOf(pathname);
  const suffix = page ? `-${page}` : '';
  const version = page ? PAGE_ICON_VERSION : ICON_VERSION;
  const manifest = `/manifest${suffix}.webmanifest?v=${version}`;
  const icon = `/apple-touch-icon${suffix}.png?v=${version}`;
  const manifestLink = linkOf('manifest');
  if (manifestLink.getAttribute('href') !== manifest) manifestLink.setAttribute('href', manifest);
  const iconLink = linkOf('apple-touch-icon');
  if (iconLink.getAttribute('href') !== icon) iconLink.setAttribute('href', icon);
  let title = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  if (page) {
    if (!title) {
      title = document.createElement('meta');
      title.name = 'apple-mobile-web-app-title';
      document.head.appendChild(title);
    }
    title.content = HOME_SCREEN_PAGES[page];
  } else {
    title?.remove();
  }
}

/**
 * 読み込んだときに合わせ、以後は画面の中で URL が変わるたびに合わせ直す。画面の入口で 1 回だけ呼ぶ。
 *
 * @remarks
 * ログインしていないときは、Google のログインからいったんトップに戻り、画面の中で元のページへ書き換える（`history.replaceState`）。
 * 読み込んだときだけ合わせていると、表示は在庫のページでも起動先はトップのままになり、ホーム画面に置くとトップが開いた
 * （第 0.617.1 版で直した）。そのため、`pushState`・`replaceState`・戻る／進むのどれでも合わせ直す。
 */
export function installHomeScreen(): void {
  applyHomeScreen();
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name].bind(history);
    history[name] = (...args: Parameters<History['pushState']>) => {
      original(...args);
      applyHomeScreen();
    };
  }
  window.addEventListener('popstate', () => applyHomeScreen());
}
