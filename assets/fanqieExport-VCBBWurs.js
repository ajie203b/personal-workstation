const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./jszip.min-DHEFKHFE.js","./index-BP7D06rv.js","./index-CuWXGZCN.css","./jszip.min-CorvNH0L.js","./docs-C8QRpREA.js","./docLocator-Bjxg1qS7.js","./tombstones-GC8H1MoZ.js","./readDocumentText-CtWsy-nU.js","./docTextIndex-B0BUN-sf.js","./pptxPackage-BEDiMZwq.js","./pdfPageText-DqzHUvhK.js"])))=>i.map(i=>d[i]);
import{an as at,_ as P}from"./index-BP7D06rv.js";import{h as it}from"./http-17PHmg7A.js";import{s as V}from"./saveFile-BZOwiDdq.js";const j=58344,K=58715,U="D在主特家军然表场4要只v和?6别还g现儿岁??此象月3出战工相o男直失世F都平文什VO将真T那当?会立些u是十张学气大爱两命全后东性通被1它乐接而感车山公了常以何可话先pi叫轻M士w着变尔快l个说少色里安花远7难师放t报认面道S?克地度I好机U民写把万同水新没书电吃像斯5为y白几日教看但第加候作上拉住有法r事应位利你声身国问马女他Y比父xAHNsX边美对所金活回意到z从j知又内因点Q三定8Rb正或夫向德听更?得告并本q过记L让打f人就者去原满体做经K走如孩cG给使物?最笑部?员等受k行一条果动光门头见往自解成处天能于名其发总母的死手入路进心来h时力多开已许d至由很界n小与Z想代么分生口再妈望次西风种带J?实情才这?E我神格长觉间年眼无不亲关结0友信下却重己老2音字m呢明之前高PB目太e9起稜她也W用方子英每理便四数期中C外样a海们任",rt="dc027189e0ba4cd";function ot(t){let n="";for(const e of t){const i=e.charCodeAt(0);if(i>=j&&i<=K){const r=U[i-j];n+=r&&r!=="?"?r:e}else n+=e}return n}function st(t){for(const n of t){const e=n.charCodeAt(0);if(e>=j&&e<=K){const i=U[e-j];if(!i||i==="?")return!0}}return!1}function ct(t,n){var r;const e=[n??""],i=t.match(/(?:最新章节|更新至|已更新至)[^。\n]{0,60}/g)??[];e.push(...i.slice(-3));for(const a of[...e].reverse()){const s=(r=/第\s*(\d{1,7})\s*[章节回]/.exec(a))==null?void 0:r[1];if(s)return Number(s)}}function H(t){const n=t.chapters.length,e=ct(t.abstract,t.lastChapterTitle),i=Math.max(n,t.chapterCount||0,e||0),r=n>0&&i<=n,a=n?r?void 0:`目录可能不完整：已加载 ${n} 章，站点声明或最新章节提示共 ${i} 章。可刷新目录或切换备用来源。`:"书源没有返回章节目录";return{...t,chapterCount:i,catalogComplete:r,catalogNote:a}}function yt(t,n){if(t.bookId!==n.bookId)return H(t);const e=[],i=new Set;for(const r of[...t.chapters,...n.chapters])!r.itemId||i.has(r.itemId)||(i.add(r.itemId),e.push({...r,index:e.length+1}));return H({...t,cover:t.cover||n.cover,abstract:t.abstract||n.abstract,wordCount:t.wordCount||n.wordCount,lastChapterTitle:t.lastChapterTitle||n.lastChapterTitle,chapterCount:Math.max(t.chapterCount,n.chapterCount),chapters:e})}class N extends Error{constructor(n="无法解析书籍页面"){super(n),this.name="FanqieParseError"}}function _t(t){const n=t.trim();if(!n)return null;const e=n.match(/(?:fanqienovel\.com|fqnovel\.com)\/reader\/(\d{6,20})/i);if(e)return{kind:"chapter",id:e[1]};const i=n.match(/(?:fanqienovel\.com|fqnovel\.com)\/(?:page|book)\/(\d{6,20})/i);if(i)return{kind:"book",id:i[1]};const r=n.match(/(?:fanqienovel\.com)\/(?:keyword|traffic-aggregation)\/(\d{6,20})/i);if(r)return{kind:"topic",id:r[1]};const a=n.match(/(?:book_id|bookId|bookid|item_id|itemId)=(\d{6,20})/i);if(a)return{kind:"auto",id:a[1]};const s=n.match(/^(\d{6,20})$/);return s?{kind:"auto",id:s[1]}:null}function W(t){const n=/window\.__INITIAL_STATE__\s*=\s*/.exec(t);if(!n)return null;const e=t.indexOf("{",n.index+n[0].length);if(e<0)return null;let i=0,r=!1,a=!1;for(let s=e;s<t.length;s++){const d=t[s];if(r){a?a=!1:d==="\\"?a=!0:d==='"'&&(r=!1);continue}if(d==='"')r=!0;else if(d==="{")i++;else if(d==="}"&&(i--,i===0))try{return JSON.parse(t.slice(e,s+1))}catch{return null}}return null}const lt={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" ",ldquo:"“",rdquo:"”",lsquo:"‘",rsquo:"’",hellip:"…",mdash:"—"};function _(t){return t.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi,(n,e)=>{if(e[0]==="#"){const i=e[1]==="x"||e[1]==="X",r=Number.parseInt(i?e.slice(2):e.slice(1),i?16:10);if(!Number.isFinite(r)||r<0||r>1114111)return n;try{return String.fromCodePoint(r)}catch{return n}}return lt[e.toLowerCase()]??n})}function ut(t){let n=t.replace(/<script[\s\S]*?<\/script>/gi,"").replace(/<style[\s\S]*?<\/style>/gi,"").replace(/<br\s*\/?>/gi,`
`).replace(/<\/(p|div|section|h[1-6]|li|blockquote)>/gi,`

`);return n=n.replace(/<[^>]+>/g,""),n=_(n),n=n.replace(/\r\n?/g,`
`).replace(/[\u200b-\u200d\u2060\ufeff]/g,"").split(`
`).map(e=>e.replace(/[ \t]+/g," ").trim()).join(`
`),n.replace(/\n{3,}/g,`

`).trim()}function b(t){return typeof t=="string"?t:typeof t=="number"?String(t):""}function A(t){const n=typeof t=="string"?Number(t.replace(/,/g,"")):t;return typeof n=="number"&&Number.isFinite(n)?n:void 0}function O(t){return Array.isArray(t)?t:[]}function y(t){return t&&typeof t=="object"&&!Array.isArray(t)?t:null}function pt(t,n){const e=t||(n===0?"已完结":n===1?"连载中":"状态未知");return/完结|断更|太监/.test(e)?{status:e,statusKind:"done"}:/连载|更新/.test(e)?{status:e,statusKind:"serial"}:{status:e,statusKind:"unknown"}}function J(t){var n;return(n=/awesome-font\/c\/([a-z0-9]+)/i.exec(t))==null?void 0:n[1]}function Z(t){const n=O(t.chapterListWithVolume),e=[],i=new Set;for(const r of n)for(const a of O(r)){const s=y(a);if(!s)continue;const d=b(s.itemId);if(!d||i.has(d))continue;i.add(d);const l=s.isPaidPublication===!0||s.isPaidStory===!0||(A(s.needPay)??0)>0;e.push({itemId:d,title:_(b(s.title)),index:e.length+1,volume:_(b(s.volume_name))||void 0,locked:s.isChapterLock===!0||l,paid:l})}return e}function It(t){var f,v;const n=y(W(t)),e=y(n==null?void 0:n.page);if(!e)throw new N("书籍页没有找到 __INITIAL_STATE__.page");const i=b(e.bookId),r=_(b(e.bookName))||_(((f=/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(t))==null?void 0:f[1])??"").trim();if(!i||!r)throw new N("书籍页缺少书名或 bookId");const a=Z(e),s=_(((v=/<span[^>]*class="info-label-yellow"[^>]*>([\s\S]*?)<\/span>/i.exec(t))==null?void 0:v[1])??"").trim(),d=O(e.categoryV2).map(w=>{var x;return _(b((x=y(w))==null?void 0:x.Name))}).filter(Boolean);if(!d.length){const w=/<span[^>]*class="info-label-grey"[^>]*>([\s\S]*?)<\/span>/gi;for(let x=w.exec(t);x;x=w.exec(t)){const $=_(x[1]).trim();$&&d.push($)}}const l=e.authorName??e.author??O(e.originalAuthors).map(w=>{var x;return(x=y(w))==null?void 0:x.AuthorName})[0],h=J(t),g=A(e.lastPublishTime);return H({bookId:i,title:r,author:_(b(l))||"佚名",cover:b(e.thumbUrl)||b(e.thumbUri)||void 0,abstract:_(b(e.abstract)||b(e.description)).trim(),...pt(s,e.creationStatus),wordCount:A(e.wordNumber),chapterCount:Math.max(a.length,A(e.chapterTotal)??0),tags:[...new Set(d)].slice(0,6),lastChapterTitle:_(b(e.lastChapterTitle))||void 0,updatedAt:g?g*1e3:void 0,chapters:a,fetchedAt:Date.now(),fontKey:h,fontChanged:!!h&&h!==rt})}function St(t){var i;const n=y((i=y(t))==null?void 0:i.data);if(!n)throw new N("目录接口返回为空");const e=O(n.chapterListWithVolume);if(!e.length)throw new N("目录接口没有章节");return Z({chapterListWithVolume:e})}function X(t,n){const e=b(t.itemId),i=b(t.content),r=ot(ut(i)),a=A(t.chapterWordNumber)??A(t.wordCount),s=t.isChapterLock===!0||t.isPaidPublication===!0||t.isPaidStory===!0,d=r.replace(/\s/g,"").length,l=!!(s&&(!r||a&&a>0&&d<a*.7));return{itemId:e,title:_(b(t.title)),content:r,wordCount:a,locked:s,truncated:l,nextItemId:b(t.nextItemId)||void 0,bookId:b(t.bookId)||void 0,fontKey:n,unknownGlyphs:st(r)}}function Ct(t){var r;const n=y(W(t)),e=y((r=y(n==null?void 0:n.reader))==null?void 0:r.chapterData);if(!e)throw new N("章节页没有找到 __INITIAL_STATE__.reader.chapterData");const i=X(e,J(t));if(!i.itemId)throw new N("章节页缺少 itemId");return i}function Et(t){var i,r;const n=y((r=y((i=y(t))==null?void 0:i.data))==null?void 0:r.chapterData);if(!n)return null;const e=X(n);return e.itemId&&e.content?e:null}function Y(t){if(!t||t<=0)return"";if(t<1e4)return`${t} 字`;if(t<1e8){const n=t/1e4;return`${n>=100?n.toFixed(0):n.toFixed(1).replace(/\.0$/,"")} 万字`}return`${(t/1e8).toFixed(1).replace(/\.0$/,"")} 亿字`}function G(t){if(!t)return"";const n=new Date(t);return Number.isNaN(n.getTime())?"":at(n)}function M(t){return(t.replace(/[<>:"/\\|?*\u0000-\u001f]/g,e=>({"<":"＜",">":"＞",":":"：",'"':"＂","/":"／","\\":"＼","|":"｜","?":"？","*":"＊"})[e]??"").replace(/\s+/g," ").trim().replace(/[. ]+$/,"")||"小说").slice(0,80)}function Q(t){return[...t].sort((n,e)=>n.index-e.index)}function dt(t,n){const e=[`《${t.title}》`,`作者：${t.author}`,`状态：${t.status||"未知"}`],i=Y(t.wordCount);i&&e.push(`字数：${i}`),e.push(`已收录：${n} / ${t.chapterCount} 章`);const r=G(t.updatedAt);return r&&e.push(`官网更新：${r}`),t.abstract&&e.push("","简介：",t.abstract),e.push("","—".repeat(18),""),e.join(`
`)}function tt(t,n){const e=Q(n),i=[dt(t,e.length)];let r="";for(const a of e){a.volume&&a.volume!==r&&(r=a.volume,i.push(`
【${r}】
`));const s=a.content.trim()===a.title.trim()?"":a.content;i.push(`
${a.title}

${s}
`)}return new Blob(["\uFEFF"+i.join(`
`)],{type:"text/plain;charset=utf-8"})}function u(t){return t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;")}function et(t){return t.split(`
`).map(n=>n.trim()).filter(Boolean).map(n=>`<p>${u(n)}</p>`).join(`
`)}function D(t,n){return`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${u(t)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${n}
</body>
</html>`}function mt(t,n){const e=new Uint8Array(t.slice(0,16));if(e.length<4)return null;if(e[0]===255&&e[1]===216)return{ext:"jpg",mediaType:"image/jpeg"};if(e[0]===137&&e[1]===80&&e[2]===78&&e[3]===71)return{ext:"png",mediaType:"image/png"};if(e.length>=12&&e[0]===82&&e[1]===73&&e[2]===70&&e[3]===70&&e[8]===87&&e[9]===69&&e[10]===66&&e[11]===80)return{ext:"webp",mediaType:"image/webp"};if(e[0]===71&&e[1]===73&&e[2]===70)return{ext:"gif",mediaType:"image/gif"};if(n.startsWith("image/")){const i=n.split(";")[0].trim().toLowerCase();return{ext:i==="image/png"?"png":i==="image/webp"?"webp":i==="image/gif"?"gif":"jpg",mediaType:i}}return null}async function ft(t){if(!t)return null;const n=t.replace(/^http:\/\//i,"https://");try{const{bytes:e,contentType:i}=await it(n,{timeoutMs:6e3,proxyFallback:!0}),r=mt(e,i);return r?{filename:`cover.${r.ext}`,mediaType:r.mediaType,bytes:e}:null}catch{return null}}function ht(t,n){const e=Y(t.wordCount),i=G(t.updatedAt),r=[`<p><strong>书名：</strong>${u(t.title)}</p>`,`<p><strong>作者：</strong>${u(t.author||"佚名")}</p>`,t.status?`<p><strong>状态：</strong>${u(t.status)}</p>`:"",e?`<p><strong>字数：</strong>${u(e)}</p>`:"",`<p><strong>章节：</strong>已收录 ${n} / ${t.chapterCount||n} 章</p>`,i?`<p><strong>更新：</strong>${u(i)}</p>`:"",t.tags.length?`<p><strong>标签：</strong>${u(t.tags.join(" · "))}</p>`:""].filter(Boolean),a=t.abstract?`  <h2>简介正文</h2>
  ${et(t.abstract)}`:"";return D(`书籍简介 - ${t.title}`,`  <div class="intro">
    <h1>书籍简介</h1>
    <div class="intro-meta">
      ${r.join(`
      `)}
    </div>
${a}
  </div>`)}async function R(t,n,e){var F,z,q;const i=Q(n);if(!i.length)throw new Error("还没有下载任何章节");const r=(await P(async()=>{const{default:o}=await import("./jszip.min-DHEFKHFE.js").then(c=>c.j);return{default:o}},__vite__mapDeps([0,1,2,3]),import.meta.url)).default,a=new r;a.file("mimetype","application/epub+zip",{compression:"STORE"}),a.file("META-INF/container.xml",`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);const s=(e==null?void 0:e.embedCover)===!1?null:await ft(t.cover);s&&a.file(`OEBPS/${s.filename}`,s.bytes);const d=i.map((o,c)=>{const m=`chapter-${String(c+1).padStart(4,"0")}.xhtml`,C=o.content.trim()===o.title.trim()?"":et(o.content);return a.file(`OEBPS/${m}`,D(o.title,`  <h1>${u(o.title)}</h1>
  ${C}`)),{ch:o,name:m,id:`c${String(c+1).padStart(4,"0")}`}}),l=[];for(const o of d){const c=((F=o.ch.volume)==null?void 0:F.trim())||void 0,m=l[l.length-1];!m||m.volume!==c?l.push({volume:c,chapters:[o]}):m.chapters.push(o)}const h=l.some(o=>!!o.volume),g=h&&(e==null?void 0:e.volumePages)!==!1,f=[];if(g){let o=0;for(const c of l){if(!c.volume)continue;o++;const m=`volume-${String(o).padStart(4,"0")}.xhtml`,C=`v${String(o).padStart(4,"0")}`;c.pageName=m,c.pageId=C,f.push({id:C,name:m});const T=((z=c.chapters[0])==null?void 0:z.ch.title)??"",k=((q=c.chapters[c.chapters.length-1])==null?void 0:q.ch.title)??"",nt=c.chapters.length>1?`共 ${c.chapters.length} 章 · ${T} — ${k}`:`共 ${c.chapters.length} 章 · ${T}`;a.file(`OEBPS/${m}`,D(c.volume,`  <div class="volume-page">
    <h1>${u(c.volume)}</h1>
    <p>${u(nt)}</p>
  </div>`))}}a.file("OEBPS/style.css",`body { font-family: "Noto Serif SC", "Songti SC", serif; line-height: 1.85; margin: 1.2em; }
h1 { font-size: 1.4em; line-height: 1.5; margin: 1em 0 1.2em; }
h2 { font-size: 1.15em; line-height: 1.5; margin: 1.2em 0 0.6em; }
p { margin: 0.75em 0; text-indent: 2em; }
.cover { text-align: center; padding: 2.5em 1em 2em; page-break-after: always; break-after: page; }
.cover-image { max-width: 72%; max-height: 24em; height: auto; margin: 0 auto 1.4em; display: block; }
.cover h1 { font-size: 1.9em; text-indent: 0; margin: 0.4em 0; }
.cover p { text-indent: 0; color: #666; margin: 0.3em 0; }
.intro { page-break-after: always; break-after: page; }
.intro-meta { margin: 1em 0 1.4em; padding: 0.75em 1em; border-left: 3px solid #cccccc; }
.intro-meta p { text-indent: 0; margin: 0.25em 0; font-size: 0.92em; color: #555555; }
.volume-page { text-align: center; padding: 4em 1em 2em; page-break-after: always; break-after: page; }
.volume-page h1 { font-size: 1.55em; margin: 0 0 0.6em; text-indent: 0; }
.volume-page p { text-indent: 0; color: #666666; font-size: 0.92em; }`);const v=s?`  <div class="cover">
    <img class="cover-image" src="${s.filename}" alt="${u(t.title)}"/>
    <h1>${u(t.title)}</h1>
    <p>${u(t.author)}</p>
  </div>`:`  <div class="cover">
    <h1>${u(t.title)}</h1>
    <p>${u(t.author)}</p>
  </div>`;a.file("OEBPS/cover.xhtml",D("封面",v)),a.file("OEBPS/intro.xhtml",ht(t,i.length));const w=['      <li><a href="cover.xhtml">封面</a></li>','      <li><a href="intro.xhtml">书籍简介</a></li>'];for(const o of l)if(o.volume){const c=o.pageName?`<a href="${o.pageName}">${u(o.volume)}</a>`:`<span>${u(o.volume)}</span>`,m=o.chapters.map(({ch:C,name:T})=>`          <li><a href="${T}">${u(C.title)}</a></li>`).join(`
`);w.push(`      <li>
        ${c}
        <ol>
${m}
        </ol>
      </li>`)}else for(const{ch:c,name:m}of o.chapters)w.push(`      <li><a href="${m}">${u(c.title)}</a></li>`);a.file("OEBPS/nav.xhtml",`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="utf-8"/><title>目录</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${w.join(`
`)}
    </ol>
  </nav>
</body>
</html>`);let x=1;const $=[`    <navPoint id="np-intro" playOrder="${x++}">
      <navLabel><text>书籍简介</text></navLabel>
      <content src="intro.xhtml"/>
    </navPoint>`];let I=0,E=0;for(const o of l)if(o.volume){I++;const c=x++,m=o.pageName??o.chapters[0].name,C=o.chapters.map(({ch:T,name:k})=>(E++,`      <navPoint id="np${E}" playOrder="${x++}">
        <navLabel><text>${u(T.title)}</text></navLabel>
        <content src="${k}"/>
      </navPoint>`)).join(`
`);$.push(`    <navPoint id="np-vol-${I}" playOrder="${c}">
      <navLabel><text>${u(o.volume)}</text></navLabel>
      <content src="${m}"/>
${C}
    </navPoint>`)}else for(const{ch:c,name:m}of o.chapters)E++,$.push(`    <navPoint id="np${E}" playOrder="${x++}">
      <navLabel><text>${u(c.title)}</text></navLabel>
      <content src="${m}"/>
    </navPoint>`);a.file("OEBPS/toc.ncx",`<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:fanqie:${u(t.id)}"/>
    <meta name="dtb:depth" content="${h?"2":"1"}"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${u(t.title)}</text></docTitle>
  <navMap>
${$.join(`
`)}
  </navMap>
</ncx>`);const B=[s?`    <item id="cover-image" href="${s.filename}" media-type="${s.mediaType}" properties="cover-image"/>`:"",...f.map(({id:o,name:c})=>`    <item id="${o}" href="${c}" media-type="application/xhtml+xml"/>`),...d.map(({name:o,id:c})=>`    <item id="${c}" href="${o}" media-type="application/xhtml+xml"/>`)].filter(Boolean),p=['    <itemref idref="cover"/>','    <itemref idref="intro"/>'];for(const o of l){o.pageId&&p.push(`    <itemref idref="${o.pageId}"/>`);for(const{id:c}of o.chapters)p.push(`    <itemref idref="${c}"/>`)}const S=t.tags.map(o=>`    <dc:subject>${u(o)}</dc:subject>`).join(`
`),L=new Date().toISOString().replace(/\.\d{3}Z$/,"Z");return a.file("OEBPS/content.opf",`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:fanqie:${u(t.id)}</dc:identifier>
    <dc:title>${u(t.title)}</dc:title>
    <dc:creator>${u(t.author)}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:description>${u(t.abstract)}</dc:description>
    <dc:source>https://fanqienovel.com/page/${u(t.id)}</dc:source>
${s?`    <meta name="cover" content="cover-image"/>
`:""}${S}
    <meta property="dcterms:modified">${L}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="intro" href="intro.xhtml" media-type="application/xhtml+xml"/>
${B.join(`
`)}
  </manifest>
  <spine toc="ncx">
${p.join(`
`)}
  </spine>
</package>`),a.generateAsync({type:"blob",mimeType:"application/epub+zip",compression:"DEFLATE"})}async function gt(t,n,e){const i=e==="txt"?tt(t,n):await R(t,n);return V(i,M(t.title)+"."+e)}async function xt(t,n){const e=(await P(async()=>{const{default:l}=await import("./jszip.min-DHEFKHFE.js").then(h=>h.j);return{default:l}},__vite__mapDeps([0,1,2,3]),import.meta.url)).default,i=async l=>{var f;const h=await e.loadAsync(await l.arrayBuffer()),g=await((f=h.file("OEBPS/content.opf"))==null?void 0:f.async("string"))??"";return Promise.all(Array.from(g.matchAll(/<itemref idref="([^"]+)"\/>/g),async([,v])=>{var w,x,$;if(v==="cover"||v==="intro")return v;if(/^c\d+$/.test(v))return(w=h.file(`OEBPS/chapter-${v.slice(1)}.xhtml`))==null?void 0:w.async("string");if(/^v\d+$/.test(v)){const I=await((x=h.file(`OEBPS/volume-${v.slice(1)}.xhtml`))==null?void 0:x.async("string"));return($=I==null?void 0:I.match(/<h1>[^<]*<\/h1>/))==null?void 0:$[0]}}))},[r,a]=await Promise.all([i(t),i(n)]),s=new Map;a.forEach((l,h)=>{if(!l)return;const g=s.get(l);g?g.push(h):s.set(l,[h])});const d=new Map;return r.forEach((l,h)=>{var f;const g=l?(f=s.get(l))==null?void 0:f.shift():void 0;g!==void 0&&d.set(h,g)}),d}async function vt(t,n){var B;const e=await R(t,n),i=new File([e],`${M(t.title)}.epub`,{type:"application/epub+zip"}),r=`fanqie:${t.id}`,[{db:a},{importDoc:s},{sha256Hex:d}]=await Promise.all([P(()=>import("./index-BP7D06rv.js").then(p=>p.bn),__vite__mapDeps([1,2]),import.meta.url),P(()=>import("./docs-C8QRpREA.js"),__vite__mapDeps([4,1,2,5,6,7]),import.meta.url),P(()=>import("./modelCache-DeTdRTgm.js"),[],import.meta.url)]),l=await a.docs.where("sourceUrl").equals(r).filter(p=>!p.deletedAt).first();if(!l){const p=await s(i);return await a.docs.update(p.doc.id,{sourceUrl:r,updatedAt:Date.now()}),p.doc.id}const h=await e.arrayBuffer(),g=await d(h);if(g===l.hash)return l.id;const f=l.hash,v=Date.now(),w=new Blob([h],{type:"application/epub+zip"}),x=(B=await a.blobs.get(f))==null?void 0:B.blob,$=x?await xt(x,w).catch(()=>{}):void 0,I=p=>($==null?void 0:$.get(p))??p;await a.transaction("rw",[a.docs,a.blobs,a.positions,a.annotations,a.bookmarks,a.docText,a.tombstones],async()=>{var q;const p=await a.docs.get(l.id);if((p==null?void 0:p.hash)===g&&!p.deletedAt)return;if((p==null?void 0:p.hash)!==f||p.deletedAt)throw new Error("文档已变更，请重新打开书籍");await a.blobs.put({hash:g,blob:w}),await a.docs.update(l.id,{hash:g,title:t.title.trim()||l.title,size:w.size,updatedAt:v,sourceUrl:r});const S=await a.positions.get(f);if(S){const o=((q=S.progress)==null?void 0:q.kind)==="flow"?{...S.progress,segIdx:I(S.progress.segIdx)}:S.progress;await a.positions.put({...S,progress:o,hash:g,updatedAt:v}),await a.positions.delete(f),await a.tombstones.put({id:f,ts:v})}const L=await a.annotations.where("docHash").equals(f).toArray();L.length&&await a.annotations.bulkPut(L.map(o=>{var c;return{...o,docHash:g,blockIdx:o.blockIdx==null?o.blockIdx:I(o.blockIdx),textAnchors:(c=o.textAnchors)==null?void 0:c.map(m=>({...m,blockIdx:I(m.blockIdx)})),updatedAt:v}}));const F=await a.bookmarks.where("docHash").equals(f).toArray();F.length&&await a.bookmarks.bulkPut(F.map(o=>({...o,docHash:g,anchor:o.anchor.replace(/^f(\d+)(?=@|$)/,(c,m)=>`f${I(Number(m))}`),updatedAt:v}))),await a.docs.where("hash").equals(f).count()===0&&(await a.blobs.delete(f),await a.docText.delete(f))});const E=await a.docs.get(l.id);return E&&P(async()=>{const{indexDoc:p}=await import("./docTextIndex-B0BUN-sf.js");return{indexDoc:p}},__vite__mapDeps([8,1,2,7,9,10]),import.meta.url).then(({indexDoc:p})=>p(E,w)),l.id}const Tt=Object.freeze(Object.defineProperty({__proto__:null,buildFanqieEpub:R,buildFanqieTxt:tt,escapeXml:u,importFanqieToDocs:vt,sanitizeFilename:M,saveBlob:V,saveFanqieBookFile:gt},Symbol.toStringTag,{value:"Module"}));export{_ as a,Ct as b,It as c,ot as d,ut as e,St as f,Y as g,st as h,G as i,_t as j,gt as k,vt as l,yt as m,Tt as n,Et as p,M as s,H as w};
