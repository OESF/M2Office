/**
 * @file サイトのチャットの公開のページと、会社のサイトに貼るスクリプト（仕様書 第51.8節）。
 *
 * 貼る 1 行のスクリプト（`widget.js`）は、会社のサイトの右下（か左下）に丸いボタンを置き、押すとポップアップの枠（`iframe`）で
 * M2Office のページを開くだけにする。会社のサイトのデータは読まない。読むのは開いたページの URL のパスだけで、枠のページの「#」の後ろに渡す（サーバーには届かない）。
 * 枠のページは外のスクリプト・フォント・画像を読まない。動きのスクリプトは同じ場所の 1 つのファイル（{@link SITE_CHAT_APP_SCRIPT}）だけ。
 * 値はすべて HTML や JavaScript の文字として逃がす。
 */

import type { SiteChatColors, SiteChatPalette } from './look.js';
import type { SiteChatPublicView } from './service.js';
import { SITE_CHAT_QUESTION_MAX } from '@m2office/shared';

/** 公開の口の道の頭。 */
export const SITE_CHAT_PUBLIC_PATH = '/v1/public/site-chat';

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** `<script>` の中に置ける JSON（`</script>` や改行の特別な文字で抜けられないように）。 */
const scriptJson = (v: unknown): string => JSON.stringify(v)
  .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const BASE_FONT = 'system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif';

/** 見出しの名前（設定の名前が無ければ会社の名前から）。 */
export function siteChatTitle(view: Pick<SiteChatPublicView, 'title' | 'company'>): string {
  return view.title.trim() || (view.company ? `${view.company}のチャット` : 'チャット');
}

/** 行の中の太字とリンクだけを HTML にする（先に逃がしてから当てる）。 */
function inline(text: string): string {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
}

/**
 * 規約の文（見出し・段落・太字・箇条書き・リンクだけの形。第51.4節）を HTML にする。
 *
 * @remarks 規約は保存のときに形を整えてある（`cleanTerms`）。ここでも 1 字ずつ逃がしてから決まった形だけを当てる
 */
export function siteChatTermsHtml(terms: string): string {
  const out: string[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    if (list.length) out.push(`<ul>${list.map((l) => `<li>${inline(l)}</li>`).join('')}</ul>`);
    para = [];
    list = [];
  };
  for (const raw of terms.split(/\r?\n/)) {
    const line = raw.trim();
    const h = /^(#{1,6})\s(.*)$/.exec(line);
    if (!line) { flush(); continue; }
    if (h) { flush(); out.push(h[1]!.length <= 2 ? `<h2>${inline(h[2]!.trim())}</h2>` : `<h3>${inline(h[2]!.trim())}</h3>`); continue; }
    const li = /^[-*]\s(.*)$/.exec(line);
    if (li) { if (para.length) { const p = para; para = []; out.push(`<p>${p.map(inline).join('<br>')}</p>`); } list.push(li[1]!.trim()); continue; }
    if (list.length) flush();
    para.push(line);
  }
  flush();
  return out.join('');
}

/** 色の組を CSS の変数にする。 */
const vars = (c: SiteChatColors): string =>
  `--p:${c.primary};--op:${c.onPrimary};--bg:${c.background};--sf:${c.surface};--tx:${c.text};--mu:${c.muted};--ln:${c.link};--bd:${c.border}`;

function style(p: SiteChatPalette): string {
  const font = p.font ? `"${p.font}",${BASE_FONT}` : BASE_FONT;
  const r = p.radius;
  return `:root{${vars(p.light)};color-scheme:light}@media (prefers-color-scheme:dark){:root{${vars(p.dark)};color-scheme:dark}}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;font-family:${font};font-size:15px;line-height:1.65;color:var(--tx);background:var(--bg);display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:8px;padding:10px 12px 10px 16px;background:var(--p);color:var(--op)}header h1{flex:1;min-width:0;font-size:1em;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
header button{font:inherit;font-size:.85em;color:var(--op);background:transparent;border:1px solid currentColor;border-radius:${Math.min(r, 16)}px;padding:4px 10px;cursor:pointer}
header button.x{border:0;font-size:1.4em;line-height:1;padding:2px 8px}
main{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:12px}
.b{max-width:85%;padding:10px 14px;border-radius:${r}px;white-space:pre-wrap;overflow-wrap:anywhere}
.ai{align-self:flex-start;background:var(--sf);color:var(--tx);border:1px solid var(--bd)}.me{align-self:flex-end;background:var(--p);color:var(--op)}
.ai a{color:var(--ln)}.links{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.links a{display:inline-block;padding:6px 12px;border:1px solid var(--ln);border-radius:${Math.min(r, 999)}px;color:var(--ln);text-decoration:none;font-size:.9em;white-space:normal}
.fb{display:flex;gap:6px;margin-top:8px;align-items:center;font-size:.85em;color:var(--mu)}
.fb button{font:inherit;color:var(--tx);background:var(--bg);border:1px solid var(--bd);border-radius:${Math.min(r, 999)}px;padding:3px 10px;cursor:pointer}
.note{align-self:center;font-size:.85em;color:var(--mu);text-align:center}
.typing{align-self:flex-start;color:var(--mu);font-size:.9em}
#terms{padding:16px;overflow-y:auto;flex:1}#terms h2{font-size:1.1em;margin:0 0 8px}#terms h3{font-size:1em;margin:16px 0 6px}#terms p,#terms ul{margin:0 0 10px}#terms a{color:var(--ln)}
.agree{position:sticky;bottom:0;padding:12px 0 0;background:var(--bg)}
.agree button,form button{font:inherit;font-weight:600;color:var(--op);background:var(--p);border:0;border-radius:${r}px;padding:10px 18px;cursor:pointer}
.agree button{width:100%}
form{display:flex;gap:8px;padding:10px 12px;border-top:1px solid var(--bd);background:var(--bg)}
textarea{flex:1;min-width:0;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--bd);border-radius:${r}px;padding:8px 12px;resize:none;max-height:8em}
textarea:focus,button:focus-visible,a:focus-visible{outline:2px solid var(--p);outline-offset:1px}
button:disabled{opacity:.55;cursor:default}[hidden]{display:none!important}`;
}

/**
 * ポップアップの枠の中のページ。
 *
 * @param key 公開の鍵（動きのスクリプトが質問を送る先に使う）
 */
export function renderSiteChatPage(key: string, view: SiteChatPublicView): string {
  const title = siteChatTitle(view);
  const data = { key, termsVersion: view.termsVersion, closed: view.closed, greeting: view.greeting, links: view.links, max: SITE_CHAT_QUESTION_MAX };
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${style(view.palette)}</style></head><body>`
    + `<header><h1>${esc(title)}</h1><button type="button" id="again" hidden>新しい会話</button><button type="button" class="x" id="close" aria-label="閉じる">×</button></header>`
    + `<section id="terms" hidden>${siteChatTermsHtml(view.terms)}<div class="agree"><button type="button" id="agree">同意して始める</button></div></section>`
    + `<main id="log" aria-live="polite" hidden></main>`
    + `<form id="ask" hidden><textarea id="q" rows="1" maxlength="${SITE_CHAT_QUESTION_MAX}" aria-label="質問" placeholder="質問を書いてください"></textarea><button type="submit" id="send">送信</button></form>`
    + `<script type="application/json" id="d">${scriptJson(data)}</script><script src="${SITE_CHAT_PUBLIC_PATH}/app.js"></script></body></html>`;
}

/**
 * 管理画面の見た目の見本（第51.8.1節）。スクリプトを持たず、見本のやり取りを 1 往復だけ並べる。
 *
 * @param sample 見本の質問と答え（省けば決まった見本）
 */
export function renderSiteChatPreview(view: SiteChatPublicView, sample: { question: string; answer: string } = { question: '営業時間を教えてください', answer: '平日の 10 時から 18 時までです。' }): string {
  const title = siteChatTitle(view);
  const link = view.links[0];
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${style(view.palette)}</style></head><body>`
    + `<header><h1>${esc(title)}</h1><button type="button" class="x" tabindex="-1" aria-hidden="true">×</button></header>`
    + `<main>${view.greeting ? `<div class="b ai">${esc(view.greeting)}</div>` : ''}<div class="b me">${esc(sample.question)}</div>`
    + `<div class="b ai">${esc(sample.answer)}${link ? `<div class="links"><a>${esc(link.label)}</a></div>` : ''}<div class="fb"><button type="button" tabindex="-1">解決した</button><button type="button" tabindex="-1">解決しない</button></div></div></main>`
    + `<form><textarea rows="1" disabled placeholder="質問を書いてください"></textarea><button type="button" disabled>送信</button></form></body></html>`;
}

/** 鍵が違う・会社を止めたときのページ（区別を出さない）。 */
export function renderSiteChatMissing(): string {
  return '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">'
    + '<title>チャット</title><style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;line-height:1.7}</style></head>'
    + '<body><p>このチャットは、いまはご利用いただけません。</p></body></html>';
}

/**
 * 枠のページに出してよい親のサイト（`Content-Security-Policy: frame-ancestors` の値）。
 *
 * @remarks 登録したドメインと、その下のサブドメイン（`www.` など）の HTTPS のページだけ。管理画面の見本のため、同じ場所（`'self'`）も許す
 */
export function siteChatFrameAncestors(domains: readonly string[]): string {
  return ["'self'", ...domains.flatMap((d) => [`https://${d}`, `https://*.${d}`])].join(' ');
}

/**
 * 会社のサイトに貼るスクリプト（`widget.js`）。鍵ごとに、ボタンの色・位置・名前を入れて返す。
 *
 * @remarks 会社のサイトの CSP が `style` の属性を許さなくても動くよう、見た目は CSSOM（`element.style`）で当てる。
 * 同じページに 2 回貼られても、ボタンは 1 つだけにする。M2Office の場所は、このスクリプトを読んだ URL から決める。
 * ボタンのアイコンは、ロゴを使うときは M2Office の同じ場所のロゴ（`…/icon`）を白い丸に出し、読めなければ吹き出しに戻す（第51.8.1節）
 */
export function siteChatWidgetScript(key: string, view: SiteChatPublicView): string {
  const cfg = {
    key, title: siteChatTitle(view), side: view.position === 'left' ? 'left' : 'right',
    primary: view.palette.light.primary, onPrimary: view.palette.light.onPrimary, radius: view.palette.radius,
    icon: view.icon ? `/v1/public/site-chat/${encodeURIComponent(key)}/icon?v=${encodeURIComponent(view.icon)}` : '',
  };
  return `/* M2Office のサイトのチャット */\n(function(){var cfg=${scriptJson(cfg)};${WIDGET_BODY}})();\n`;
}

/** 貼るスクリプトの本体（`cfg` を受けて動く）。 */
const WIDGET_BODY = String.raw`
var d=document,s=d.currentScript;if(!s||window.m2oSiteChat)return;window.m2oSiteChat=true;
var origin=new URL(s.src).origin,open=false,frame=null,panel=null,btn=null,mq=window.matchMedia('(max-width: 480px)');
function css(el,o){for(var k in o)el.style[k]=o[k];}
function layout(){if(!panel)return;var side={};side[cfg.side]='20px';
if(mq.matches){css(panel,{top:'0',bottom:'0',left:'0',right:'0',width:'100%',height:'100%',borderRadius:'0'});btn.style.display=open?'none':'flex';}
else{css(panel,{top:'auto',bottom:'88px',left:cfg.side==='left'?'20px':'auto',right:cfg.side==='right'?'20px':'auto',width:'380px',height:'min(620px, calc(100vh - 110px))',borderRadius:cfg.radius+'px'});btn.style.display='flex';}}
function show(v){open=v;btn.setAttribute('aria-expanded',v?'true':'false');
if(v&&!panel){panel=d.createElement('div');css(panel,{position:'fixed',zIndex:'2147483001',overflow:'hidden',boxShadow:'0 8px 30px rgba(0,0,0,.28)',background:'#fff'});
frame=d.createElement('iframe');frame.title=cfg.title;frame.src=origin+'/v1/public/site-chat/'+cfg.key+'/#'+encodeURIComponent(location.pathname);
css(frame,{border:'0',width:'100%',height:'100%',display:'block'});panel.appendChild(frame);d.body.appendChild(panel);}
if(panel){panel.style.display=v?'block':'none';layout();}if(v&&frame)frame.focus();}
function start(){btn=d.createElement('button');btn.type='button';btn.setAttribute('aria-label',cfg.title);btn.setAttribute('aria-expanded','false');
var b={position:'fixed',bottom:'20px',width:'56px',height:'56px',borderRadius:'50%',border:'0',padding:'0',margin:'0',cursor:'pointer',zIndex:'2147483000',
display:'flex',alignItems:'center',justifyContent:'center',background:cfg.primary,color:cfg.onPrimary,boxShadow:'0 4px 14px rgba(0,0,0,.25)',boxSizing:'border-box',overflow:'hidden'};b[cfg.side]='20px';css(btn,b);
function glyph(){css(btn,{background:cfg.primary,border:'0'});var ns='http://www.w3.org/2000/svg',svg=d.createElementNS(ns,'svg'),p=d.createElementNS(ns,'path');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','28');svg.setAttribute('height','28');svg.setAttribute('aria-hidden','true');
p.setAttribute('d','M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z');p.setAttribute('fill','currentColor');svg.appendChild(p);btn.appendChild(svg);}
if(cfg.icon){var im=d.createElement('img');im.alt='';im.setAttribute('aria-hidden','true');css(btn,{background:'#fff',border:'2px solid '+cfg.primary});
css(im,{width:'38px',height:'38px',objectFit:'contain',display:'block',pointerEvents:'none'});im.addEventListener('error',function(){if(im.parentNode)btn.removeChild(im);glyph();});im.src=origin+cfg.icon;btn.appendChild(im);}else glyph();
btn.addEventListener('click',function(){show(!open);});d.body.appendChild(btn);
window.addEventListener('message',function(e){if(e.origin===origin&&frame&&e.source===frame.contentWindow&&e.data&&e.data.m2oSiteChat==='close'){show(false);btn.focus();}});
d.addEventListener('keydown',function(e){if(open&&e.key==='Escape'){show(false);btn.focus();}});
if(mq.addEventListener)mq.addEventListener('change',layout);}
if(d.body)start();else d.addEventListener('DOMContentLoaded',start);`;

/**
 * 枠のページの動き（`app.js`。鍵によらず同じ）。
 *
 * @remarks 会話はこのタブの中だけに持つ（`sessionStorage`）。規約に同意した版は、このブラウザーだけに覚える（`localStorage`）。
 * どちらも使えない環境では、毎回規約を出し、タブの中でも会話を持ち越さない。答えの文は文字として出し、`https://` の URL だけをリンクにする
 */
export const SITE_CHAT_APP_SCRIPT = String.raw`(function(){'use strict';
var data=JSON.parse(document.getElementById('d').textContent),base='/v1/public/site-chat/'+data.key+'/';
var $=function(id){return document.getElementById(id);},log=$('log'),form=$('ask'),q=$('q'),send=$('send'),terms=$('terms'),again=$('again'),closeBtn=$('close');
var SK='m2o-site-chat:'+data.key,TK='m2o-site-chat-terms:'+data.key,busy=false,path='';
try{path=decodeURIComponent(location.hash.slice(1)).split(/[?#]/)[0].slice(0,300);}catch(e){}
function load(){try{return JSON.parse(sessionStorage.getItem(SK)||'null');}catch(e){return null;}}
function save(){try{sessionStorage.setItem(SK,JSON.stringify(state));}catch(e){}}
function agreed(){try{return Number(localStorage.getItem(TK))===data.termsVersion;}catch(e){return false;}}
function remember(){try{localStorage.setItem(TK,String(data.termsVersion));}catch(e){}}
var state=load()||{id:'',items:[],ended:false};
if(window.parent===window)closeBtn.hidden=true;
closeBtn.addEventListener('click',function(){window.parent.postMessage({m2oSiteChat:'close'},'*');});
function text(el,s){var parts=String(s).split(/(https:\/\/[^\s<>"'\u3000-\u303f\uff08-\uff09]+)/);for(var i=0;i<parts.length;i++){if(i%2){var a=document.createElement('a');a.href=parts[i];a.target='_blank';a.rel='noopener noreferrer';a.textContent=parts[i];el.appendChild(a);}else if(parts[i])el.appendChild(document.createTextNode(parts[i]));}}
function links(el,list){if(!list||!list.length)return;var w=document.createElement('div');w.className='links';list.forEach(function(l){var tel=/^tel:\+?[0-9]+$/.test(l.url);if(!tel&&!/^https:\/\//.test(l.url))return;var a=document.createElement('a');a.href=l.url;if(!tel){a.target='_blank';a.rel='noopener noreferrer';}a.textContent=l.label||l.url;w.appendChild(a);});el.appendChild(w);}
function feedback(el,item){if(!item.turnId||item.done)return;var w=document.createElement('div');w.className='fb';
[['解決した',true],['解決しない',false]].forEach(function(x){var b=document.createElement('button');b.type='button';b.textContent=x[0];b.addEventListener('click',function(){item.done=true;save();
w.textContent='お知らせいただき、ありがとうございます。';post('feedback',{conversationId:state.id,turnId:item.turnId,resolved:x[1]}).catch(function(){});});w.appendChild(b);});el.appendChild(w);}
function bubble(item){var el=document.createElement('div');if(item.who==='note'){el.className='note';el.textContent=item.text;}
else{el.className='b '+(item.who==='me'?'me':'ai');if(item.who==='me')el.textContent=item.text;else{text(el,item.text);links(el,item.links);feedback(el,item);}}log.appendChild(el);}
function render(){log.textContent='';if(data.greeting)bubble({who:'ai',text:data.greeting});state.items.forEach(bubble);log.scrollTop=log.scrollHeight;}
function push(item){if(item.who!=='note'||state.id){state.items.push(item);save();}bubble(item);log.scrollTop=log.scrollHeight;}
function post(p,body){return fetch(base+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),credentials:'omit',cache:'no-store'})
.then(function(r){if(r.status===404)return{kind:'not_found'};if(!r.ok)return{kind:'error'};return r.status===204?{kind:'ok'}:r.json();});}
function setBusy(v){busy=v;send.disabled=v;}
function failed(){push({who:'ai',text:'ただいまお答えできません。しばらくしてからお試しください。',links:data.links});setBusy(false);}
function show(view){terms.hidden=view!=='terms';log.hidden=view==='terms';form.hidden=view!=='chat'||state.ended;again.hidden=view!=='chat'||(!state.ended&&state.items.length===0);}
function closed(list){log.hidden=false;terms.hidden=true;form.hidden=true;log.textContent='';bubble({who:'ai',text:'ただいまご利用いただけません。',links:list||data.links});}
function start(){setBusy(true);post('open',{termsVersion:data.termsVersion,pagePath:path}).then(function(r){setBusy(false);
if(r.kind==='ok'){state={id:r.conversationId,items:[],ended:false};save();render();show('chat');q.focus();}
else if(r.kind==='terms'){location.reload();}
else if(r.kind==='closed'){closed(r.links);}
else if(r.kind==='busy'){render();show('chat');form.hidden=true;push({who:'ai',text:r.text,links:r.links});}
else{render();show('chat');form.hidden=true;failed();}},function(){render();show('chat');form.hidden=true;failed();});}
function begin(){if(data.closed){closed();return;}if(state.id){render();show('chat');return;}if(agreed()){start();return;}show('terms');$('agree').focus();}
$('agree').addEventListener('click',function(){remember();start();});
again.addEventListener('click',function(){state={id:'',items:[],ended:false};save();start();});
q.addEventListener('input',function(){q.style.height='auto';q.style.height=Math.min(q.scrollHeight,160)+'px';});
q.addEventListener('keydown',function(e){if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();form.requestSubmit?form.requestSubmit():form.dispatchEvent(new Event('submit',{cancelable:true}));}});
form.addEventListener('submit',function(e){e.preventDefault();var s=q.value.trim();if(!s||busy)return;if(s.length>data.max){push({who:'note',text:'質問は '+data.max+' 字までです。'});return;}
push({who:'me',text:s});q.value='';q.style.height='auto';setBusy(true);var t=document.createElement('div');t.className='typing';t.textContent='答えを用意しています…';log.appendChild(t);log.scrollTop=log.scrollHeight;
post('ask',{conversationId:state.id,question:s}).then(function(r){t.remove();setBusy(false);
if(r.kind==='answer'){push({who:'ai',text:r.text,links:r.links,turnId:r.turnId});if(r.remaining<=0){state.ended=true;save();show('chat');}else if(r.remaining<=3)push({who:'note',text:'この会話で、あと '+r.remaining+' 回質問できます。'});}
else if(r.kind==='invalid'){if(/始め直/.test(r.reason)){state.ended=true;save();show('chat');}push({who:'note',text:r.reason});}
else if(r.kind==='busy'||r.kind==='closed'||r.kind==='ended'){push({who:'ai',text:r.text,links:r.links});if(r.kind!=='busy'){state.ended=true;save();show('chat');}}
else failed();q.focus();},function(){t.remove();failed();});});
begin();})();
`;
