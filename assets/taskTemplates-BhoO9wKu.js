import{C as n}from"./index-DdOM-QW-.js";/**
 * @license lucide-react v0.474.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const y=[["path",{d:"M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z",key:"i9b6wo"}],["line",{x1:"4",x2:"4",y1:"22",y2:"15",key:"1cm3nv"}]],d=n("Flag",y);/**
 * @license lucide-react v0.474.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const c=[["line",{x1:"4",x2:"20",y1:"9",y2:"9",key:"4lhtct"}],["line",{x1:"4",x2:"20",y1:"15",y2:"15",key:"vyu0kd"}],["line",{x1:"10",x2:"8",y1:"3",y2:"21",key:"1ggp8o"}],["line",{x1:"16",x2:"14",y1:"3",y2:"21",key:"weycgp"}]],k=n("Hash",c),g=[{id:"weekly-report",name:"周报流程",title:"整理并提交本周工作周报",priority:1,tier:"today",tags:["工作"],subtasks:["汇总本周核心产出与关键数据","整理阻塞问题与待协调事项","列出下周重点计划与里程碑","通读校对并提交发送"]},{id:"paper-submit",name:"论文投稿",title:"完成论文投稿前检查",priority:1,tags:["科研"],subtasks:["核对模板排版、页数与摘要字数限制","检查图表清晰度与公式/图表编号","统一参考文献格式（GB/T 7714 / BibTeX）","完成匿名化与 PDF 字体嵌入核验"]},{id:"exam-review",name:"考前复习",title:"完成本阶段考前冲刺复习",priority:1,tags:["学业"],subtasks:["梳理全书知识导图与高频考点","刷完近三年真题与课后核心题","汇总错题与核心公式速记卡","考前快速复盘薄弱章节"]},{id:"release-check",name:"发版核验",title:"执行版本发布前检查清单",priority:0,tags:["开发"],subtasks:["跑通类型检查、Lint 与全量单元测试","验证生产构建与关键端到端路径","更新版本号与发布变更说明","发版后线上抽测并确认回滚预案"]}];function p(a,t){const i=(t.query??"").trim().toLowerCase(),s=t.priority??"all",r=(t.tag??"").trim(),o=!!t.onlyWithDoc;return!i&&s==="all"&&!r&&!o?[...a]:a.filter(e=>!(s!=="all"&&e.priority!==s||r&&!e.tags.includes(r)||o&&!e.docRef&&!e.folderId||i&&!`${e.title}
${e.notes??""}
${e.tags.join(" ")}
${(e.subtasks??[]).map(l=>l.title).join(" ")}`.toLowerCase().includes(i)))}export{d as F,k as H,g as T,p as f};
