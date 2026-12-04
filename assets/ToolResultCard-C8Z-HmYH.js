import{C as m,j as e,g as k,r as x,W as p}from"./index-DdOM-QW-.js";import{f}from"./format-CMHvJ6mx.js";/**
 * @license lucide-react v0.474.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const u=[["path",{d:"M4 22h14a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v4",key:"1pf5j1"}],["path",{d:"M14 2v4a2 2 0 0 0 2 2h4",key:"tnqrlb"}],["path",{d:"m3 15 2 2 4-4",key:"1lhrkk"}]],y=m("FileCheck2",u);/**
 * @license lucide-react v0.474.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const v=[["path",{d:"M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z",key:"1rqfz7"}],["path",{d:"M14 2v4a2 2 0 0 0 2 2h4",key:"tnqrlb"}],["circle",{cx:"10",cy:"12",r:"2",key:"737tya"}],["path",{d:"m20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22",key:"wt3hpn"}]],M=m("FileImage",v);/**
 * @license lucide-react v0.474.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const j=[["circle",{cx:"6",cy:"6",r:"3",key:"1lh9wr"}],["path",{d:"M8.12 8.12 12 12",key:"1alkpv"}],["path",{d:"M20 4 8.12 15.88",key:"xgtan2"}],["circle",{cx:"6",cy:"18",r:"3",key:"fqmcym"}],["path",{d:"M14.8 14.8 20 20",key:"ptml3r"}]],N=m("Scissors",j);function b({from:a,to:s}){const[r,t]=x.useState(a!==void 0&&!p()?a:s);return x.useEffect(()=>{if(a===void 0||a===s||p()){t(s);return}let n=0;const o=360,d=performance.now(),c=l=>{const i=Math.min(1,(l-d)/o),h=1-(1-i)**3;t(Math.round(a+(s-a)*h)),i<1&&(n=requestAnimationFrame(c))};return n=requestAnimationFrame(c),()=>cancelAnimationFrame(n)},[a,s]),e.jsx(e.Fragment,{children:f(r)})}function q({title:a,meta:s,outputBytes:r,originalBytes:t,summary:n,icon:o,preview:d,actions:c,tone:l="primary",ariaLabel:i="处理结果",className:h}){return e.jsxs("section",{"aria-label":i,className:k("enter flex flex-col gap-3 rounded-md border p-3.5",l==="primary"?"border-primary/25 bg-primary-soft/30":"border-outline bg-surface-2/80",h),children:[e.jsxs("div",{className:"flex items-center gap-2.5",children:[e.jsx("span",{className:"shrink-0 text-primary","aria-hidden":!0,children:o??e.jsx(y,{size:20})}),e.jsxs("div",{className:"min-w-0 flex-1",children:[e.jsx("h3",{className:"break-all text-sm font-semibold text-on-surface",children:a}),(s!==void 0||r!==void 0)&&e.jsxs("p",{className:"text-xs tabular-nums text-on-surface-2",children:[r!==void 0&&e.jsxs(e.Fragment,{children:[t!==void 0&&e.jsxs(e.Fragment,{children:[f(t)," → "]}),e.jsx(b,{from:t,to:r})]}),r!==void 0&&s!==void 0&&" · ",s]})]})]}),n&&e.jsx("div",{className:"text-xs text-on-surface-2 leading-relaxed",role:"status",children:n}),d,c]})}export{M as F,N as S,q as T};
