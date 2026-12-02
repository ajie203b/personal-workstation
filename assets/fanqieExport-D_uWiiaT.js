const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./jszip.min-DNP4h_HQ.js","./index-C2uX1OKG.js","./index-1pbsl79F.css","./jszip.min-3bq6tkus.js","./docTextIndex-BOSz2dDb.js","./pptxPackage-BEDiMZwq.js","./pdfPageText-DqzHUvhK.js"])))=>i.map(i=>d[i]);
import{_ as S,U as R}from"./index-C2uX1OKG.js";import{f as C,a as j}from"./fanqie-Cb2xGrWZ.js";import{s as V}from"./saveFile-CQ0bHukV.js";function D(t){return(t.replace(/[<>:"/\\|?*\u0000-\u001f]/g,e=>({"<":"＜",">":"＞",":":"：",'"':"＂","/":"／","\\":"＼","|":"｜","?":"？","*":"＊"})[e]??"").replace(/\s+/g," ").trim().replace(/[. ]+$/,"")||"小说").slice(0,80)}function L(t){return[...t].sort((o,e)=>o.index-e.index)}function M(t,o){const e=[`《${t.title}》`,`作者：${t.author}`,`状态：${t.status||"未知"}`],l=C(t.wordCount);l&&e.push(`字数：${l}`),e.push(`已收录：${o} / ${t.chapterCount} 章`);const m=j(t.updatedAt);return m&&e.push(`官网更新：${m}`),t.abstract&&e.push("","简介：",t.abstract),e.push("","—".repeat(18),""),e.join(`
`)}function U(t,o){const e=L(o),l=[M(t,e.length)];let m="";for(const n of e){n.volume&&n.volume!==m&&(m=n.volume,l.push(`
【${m}】
`));const u=n.content.trim()===n.title.trim()?"":n.content;l.push(`
${n.title}

${u}
`)}return new Blob(["\uFEFF"+l.join(`
`)],{type:"text/plain;charset=utf-8"})}function r(t){return t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;")}function q(t){return t.split(`
`).map(o=>o.trim()).filter(Boolean).map(o=>`<p>${r(o)}</p>`).join(`
`)}function F(t,o){return`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${r(t)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${o}
</body>
</html>`}function Z(t,o){const e=new Uint8Array(t.slice(0,16));if(e.length<4)return null;if(e[0]===255&&e[1]===216)return{ext:"jpg",mediaType:"image/jpeg"};if(e[0]===137&&e[1]===80&&e[2]===78&&e[3]===71)return{ext:"png",mediaType:"image/png"};if(e.length>=12&&e[0]===82&&e[1]===73&&e[2]===70&&e[3]===70&&e[8]===87&&e[9]===69&&e[10]===66&&e[11]===80)return{ext:"webp",mediaType:"image/webp"};if(e[0]===71&&e[1]===73&&e[2]===70)return{ext:"gif",mediaType:"image/gif"};if(o.startsWith("image/")){const l=o.split(";")[0].trim().toLowerCase();return{ext:l==="image/png"?"png":l==="image/webp"?"webp":l==="image/gif"?"gif":"jpg",mediaType:l}}return null}async function W(t){if(!t)return null;const o=t.replace(/^http:\/\//i,"https://");try{const{bytes:e,contentType:l}=await R(o,{timeoutMs:6e3,proxyFallback:!0}),m=Z(e,l);return m?{filename:`cover.${m.ext}`,mediaType:m.mediaType,bytes:e}:null}catch{return null}}function Y(t,o){const e=C(t.wordCount),l=j(t.updatedAt),m=[`<p><strong>书名：</strong>${r(t.title)}</p>`,`<p><strong>作者：</strong>${r(t.author||"佚名")}</p>`,t.status?`<p><strong>状态：</strong>${r(t.status)}</p>`:"",e?`<p><strong>字数：</strong>${r(e)}</p>`:"",`<p><strong>章节：</strong>已收录 ${o} / ${t.chapterCount||o} 章</p>`,l?`<p><strong>更新：</strong>${r(l)}</p>`:"",t.tags.length?`<p><strong>标签：</strong>${r(t.tags.join(" · "))}</p>`:""].filter(Boolean),n=t.abstract?`  <h2>简介正文</h2>
  ${q(t.abstract)}`:"";return F(`书籍简介 - ${t.title}`,`  <div class="intro">
    <h1>书籍简介</h1>
    <div class="intro-meta">
      ${m.join(`
      `)}
    </div>
${n}
  </div>`)}async function N(t,o,e){var B,I,O;const l=L(o);if(!l.length)throw new Error("还没有下载任何章节");const m=(await S(async()=>{const{default:a}=await import("./jszip.min-DNP4h_HQ.js").then(i=>i.j);return{default:a}},__vite__mapDeps([0,1,2,3]),import.meta.url)).default,n=new m;n.file("mimetype","application/epub+zip",{compression:"STORE"}),n.file("META-INF/container.xml",`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);const u=(e==null?void 0:e.embedCover)===!1?null:await W(t.cover);u&&n.file(`OEBPS/${u.filename}`,u.bytes);const _=l.map((a,i)=>{const p=`chapter-${String(i+1).padStart(4,"0")}.xhtml`,b=a.content.trim()===a.title.trim()?"":q(a.content);return n.file(`OEBPS/${p}`,F(a.title,`  <h1>${r(a.title)}</h1>
  ${b}`)),{ch:a,name:p,id:`c${String(i+1).padStart(4,"0")}`}}),s=[];for(const a of _){const i=((B=a.ch.volume)==null?void 0:B.trim())||void 0,p=s[s.length-1];!p||p.volume!==i?s.push({volume:i,chapters:[a]}):p.chapters.push(a)}const f=s.some(a=>!!a.volume),h=f&&(e==null?void 0:e.volumePages)!==!1,d=[];if(h){let a=0;for(const i of s){if(!i.volume)continue;a++;const p=`volume-${String(a).padStart(4,"0")}.xhtml`,b=`v${String(a).padStart(4,"0")}`;i.pageName=p,i.pageId=b,d.push({id:b,name:p});const P=((I=i.chapters[0])==null?void 0:I.ch.title)??"",z=((O=i.chapters[i.chapters.length-1])==null?void 0:O.ch.title)??"",H=i.chapters.length>1?`共 ${i.chapters.length} 章 · ${P} — ${z}`:`共 ${i.chapters.length} 章 · ${P}`;n.file(`OEBPS/${p}`,F(i.volume,`  <div class="volume-page">
    <h1>${r(i.volume)}</h1>
    <p>${r(H)}</p>
  </div>`))}}n.file("OEBPS/style.css",`body { font-family: "Noto Serif SC", "Songti SC", serif; line-height: 1.85; margin: 1.2em; }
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
.volume-page p { text-indent: 0; color: #666666; font-size: 0.92em; }`);const g=u?`  <div class="cover">
    <img class="cover-image" src="${u.filename}" alt="${r(t.title)}"/>
    <h1>${r(t.title)}</h1>
    <p>${r(t.author)}</p>
  </div>`:`  <div class="cover">
    <h1>${r(t.title)}</h1>
    <p>${r(t.author)}</p>
  </div>`;n.file("OEBPS/cover.xhtml",F("封面",g)),n.file("OEBPS/intro.xhtml",Y(t,l.length));const v=['      <li><a href="cover.xhtml">封面</a></li>','      <li><a href="intro.xhtml">书籍简介</a></li>'];for(const a of s)if(a.volume){const i=a.pageName?`<a href="${a.pageName}">${r(a.volume)}</a>`:`<span>${r(a.volume)}</span>`,p=a.chapters.map(({ch:b,name:P})=>`          <li><a href="${P}">${r(b.title)}</a></li>`).join(`
`);v.push(`      <li>
        ${i}
        <ol>
${p}
        </ol>
      </li>`)}else for(const{ch:i,name:p}of a.chapters)v.push(`      <li><a href="${p}">${r(i.title)}</a></li>`);n.file("OEBPS/nav.xhtml",`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="utf-8"/><title>目录</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
${v.join(`
`)}
    </ol>
  </nav>
</body>
</html>`);let $=1;const w=[`    <navPoint id="np-intro" playOrder="${$++}">
      <navLabel><text>书籍简介</text></navLabel>
      <content src="intro.xhtml"/>
    </navPoint>`];let x=0,E=0;for(const a of s)if(a.volume){x++;const i=$++,p=a.pageName??a.chapters[0].name,b=a.chapters.map(({ch:P,name:z})=>(E++,`      <navPoint id="np${E}" playOrder="${$++}">
        <navLabel><text>${r(P.title)}</text></navLabel>
        <content src="${z}"/>
      </navPoint>`)).join(`
`);w.push(`    <navPoint id="np-vol-${x}" playOrder="${i}">
      <navLabel><text>${r(a.volume)}</text></navLabel>
      <content src="${p}"/>
${b}
    </navPoint>`)}else for(const{ch:i,name:p}of a.chapters)E++,w.push(`    <navPoint id="np${E}" playOrder="${$++}">
      <navLabel><text>${r(i.title)}</text></navLabel>
      <content src="${p}"/>
    </navPoint>`);n.file("OEBPS/toc.ncx",`<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:fanqie:${r(t.id)}"/>
    <meta name="dtb:depth" content="${f?"2":"1"}"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${r(t.title)}</text></docTitle>
  <navMap>
${w.join(`
`)}
  </navMap>
</ncx>`);const A=[u?`    <item id="cover-image" href="${u.filename}" media-type="${u.mediaType}" properties="cover-image"/>`:"",...d.map(({id:a,name:i})=>`    <item id="${a}" href="${i}" media-type="application/xhtml+xml"/>`),..._.map(({name:a,id:i})=>`    <item id="${i}" href="${a}" media-type="application/xhtml+xml"/>`)].filter(Boolean),c=['    <itemref idref="cover"/>','    <itemref idref="intro"/>'];for(const a of s){a.pageId&&c.push(`    <itemref idref="${a.pageId}"/>`);for(const{id:i}of a.chapters)c.push(`    <itemref idref="${i}"/>`)}const y=t.tags.map(a=>`    <dc:subject>${r(a)}</dc:subject>`).join(`
`),T=new Date().toISOString().replace(/\.\d{3}Z$/,"Z");return n.file("OEBPS/content.opf",`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:fanqie:${r(t.id)}</dc:identifier>
    <dc:title>${r(t.title)}</dc:title>
    <dc:creator>${r(t.author)}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:description>${r(t.abstract)}</dc:description>
    <dc:source>https://fanqienovel.com/page/${r(t.id)}</dc:source>
${u?`    <meta name="cover" content="cover-image"/>
`:""}${y}
    <meta property="dcterms:modified">${T}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="intro" href="intro.xhtml" media-type="application/xhtml+xml"/>
${A.join(`
`)}
  </manifest>
  <spine toc="ncx">
${c.join(`
`)}
  </spine>
</package>`),n.generateAsync({type:"blob",mimeType:"application/epub+zip",compression:"DEFLATE"})}async function Q(t,o,e){const l=e==="txt"?U(t,o):await N(t,o);return V(l,D(t.title)+"."+e)}async function J(t,o){const e=(await S(async()=>{const{default:s}=await import("./jszip.min-DNP4h_HQ.js").then(f=>f.j);return{default:s}},__vite__mapDeps([0,1,2,3]),import.meta.url)).default,l=async s=>{var d;const f=await e.loadAsync(await s.arrayBuffer()),h=await((d=f.file("OEBPS/content.opf"))==null?void 0:d.async("string"))??"";return Promise.all(Array.from(h.matchAll(/<itemref idref="([^"]+)"\/>/g),async([,g])=>{var v,$,w;if(g==="cover"||g==="intro")return g;if(/^c\d+$/.test(g))return(v=f.file(`OEBPS/chapter-${g.slice(1)}.xhtml`))==null?void 0:v.async("string");if(/^v\d+$/.test(g)){const x=await(($=f.file(`OEBPS/volume-${g.slice(1)}.xhtml`))==null?void 0:$.async("string"));return(w=x==null?void 0:x.match(/<h1>[^<]*<\/h1>/))==null?void 0:w[0]}}))},[m,n]=await Promise.all([l(t),l(o)]),u=new Map;n.forEach((s,f)=>{if(!s)return;const h=u.get(s);h?h.push(f):u.set(s,[f])});const _=new Map;return m.forEach((s,f)=>{var d;const h=s?(d=u.get(s))==null?void 0:d.shift():void 0;h!==void 0&&_.set(f,h)}),_}async function k(t,o){var A;const e=await N(t,o),l=new File([e],`${D(t.title)}.epub`,{type:"application/epub+zip"}),m=`fanqie:${t.id}`,[{db:n},{importDoc:u},{sha256Hex:_}]=await Promise.all([S(()=>import("./index-C2uX1OKG.js").then(c=>c.dW),__vite__mapDeps([1,2]),import.meta.url),S(()=>import("./index-C2uX1OKG.js").then(c=>c.dY),__vite__mapDeps([1,2]),import.meta.url),S(()=>import("./modelCache-CVZbekeS.js"),[],import.meta.url)]),s=await n.docs.where("sourceUrl").equals(m).filter(c=>!c.deletedAt).first();if(!s){const c=await u(l);return await n.docs.update(c.doc.id,{sourceUrl:m,updatedAt:Date.now()}),c.doc.id}const f=await e.arrayBuffer(),h=await _(f);if(h===s.hash)return s.id;const d=s.hash,g=Date.now(),v=new Blob([f],{type:"application/epub+zip"}),$=(A=await n.blobs.get(d))==null?void 0:A.blob,w=$?await J($,v).catch(()=>{}):void 0,x=c=>(w==null?void 0:w.get(c))??c;await n.transaction("rw",[n.docs,n.blobs,n.positions,n.annotations,n.bookmarks,n.docText,n.tombstones],async()=>{var O;const c=await n.docs.get(s.id);if((c==null?void 0:c.hash)===h&&!c.deletedAt)return;if((c==null?void 0:c.hash)!==d||c.deletedAt)throw new Error("文档已变更，请重新打开书籍");await n.blobs.put({hash:h,blob:v}),await n.docs.update(s.id,{hash:h,title:t.title.trim()||s.title,size:v.size,updatedAt:g,sourceUrl:m});const y=await n.positions.get(d);if(y){const a=((O=y.progress)==null?void 0:O.kind)==="flow"?{...y.progress,segIdx:x(y.progress.segIdx)}:y.progress;await n.positions.put({...y,progress:a,hash:h,updatedAt:g}),await n.positions.delete(d),await n.tombstones.put({id:d,ts:g})}const T=await n.annotations.where("docHash").equals(d).toArray();T.length&&await n.annotations.bulkPut(T.map(a=>{var i;return{...a,docHash:h,blockIdx:a.blockIdx==null?a.blockIdx:x(a.blockIdx),textAnchors:(i=a.textAnchors)==null?void 0:i.map(p=>({...p,blockIdx:x(p.blockIdx)})),updatedAt:g}}));const B=await n.bookmarks.where("docHash").equals(d).toArray();B.length&&await n.bookmarks.bulkPut(B.map(a=>({...a,docHash:h,anchor:a.anchor.replace(/^f(\d+)(?=@|$)/,(i,p)=>`f${x(Number(p))}`),updatedAt:g}))),await n.docs.where("hash").equals(d).count()===0&&(await n.blobs.delete(d),await n.docText.delete(d))});const E=await n.docs.get(s.id);return E&&S(async()=>{const{indexDoc:c}=await import("./docTextIndex-BOSz2dDb.js");return{indexDoc:c}},__vite__mapDeps([4,1,2,5,6]),import.meta.url).then(({indexDoc:c})=>c(E,v)),s.id}export{N as buildFanqieEpub,U as buildFanqieTxt,r as escapeXml,k as importFanqieToDocs,D as sanitizeFilename,V as saveBlob,Q as saveFanqieBookFile};
