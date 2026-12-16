"use strict";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const icon = name => `<svg aria-hidden="true" class="icon"><use href="/icons.svg#${name}"/></svg>`;
const btn = (label, op, ref="", cls="link", sym="") =>
  `<button type="button" class="${cls}" data-op="${op}" data-ref="${esc(ref)}">${sym ? icon(sym) : ""}${esc(label)}</button>`;
const go = (page,label) => `<button type="button" class="more" data-page="${page}">${label}${icon("right")}</button>`;
const pages = {
  home: ["资产总览","grid"], assets: ["资产台账","box"], leads: ["采购线索","doc"],
  moves: ["资产流转","move"], counts: ["盘点与自查","count"], issues: ["异常待办","alert"], audit: ["操作日志","history"]
};
const take = (rows,id) => rows.find(x=>x.id===id);
const getAsset = id => take(state.assets,id);
const active = () => state.assets.filter(a=>!archived(a));
const pending = () => state.moves.filter(m=>m.state==="待确认");
const openIssues = () => state.issue_view.filter(i=>i.state!=="已处理");
const unique = rows => Array.from(new Set(rows.filter(Boolean)));
const reverse = rows => rows.slice().reverse();
const show = (text,sub) => `<div class="cell">${esc(text||"—")}${sub ? `<small>${esc(sub)}</small>` : ""}</div>`;
const today = () => new Date().toLocaleDateString("sv-SE");
const fmt = value => value ? new Date(value).toLocaleString("zh-CN",{hour12:false}) : "—";
const owner = (name) => name ?
  `<span class="person"><span class="mini c${name.codePointAt(0)%5}">${esc(Array.from(name)[0])}</span>${esc(name)}</span>` :
  '<span class="warning">待认领</span>';
function pill(s) {
  const tone = {
    "在用":"green","已核验":"green","已确认":"green","一致":"green","已处理":"gray","闲置":"gray",
    "借出":"violet","维修":"amber","待确认":"blue","处理中":"blue","待处理":"amber","待核验":"amber",
    "已退还":"gray","退货":"gray","已撤回":"gray","待复核":"amber","未找到":"red","需重新复核":"red","位置或责任不符":"red"
  }[s] || "blue";
  return `<span class="pill ${tone}">${esc(s)}</span>`;
}
function device(a) {
  const key = [["四足|机器狗","quadruped"],["底盘","rover"],["打印机","printer"],["平板|显示器","display"],["示波器|分析仪","scope"],["投影","projector"],["机械臂|协作臂","arm"],["相机|镜头|摄像","camera"],["笔记本|便携|MacBook","laptop"],
    ["工作站|服务器|主机","server"],["灵巧手|机械手|夹爪","hand"],["雷达|传感|惯导","sensor"],["机器人|样机|四足","robot"]]
    .find(([pattern])=>new RegExp(pattern,"i").test(a.name))?.[1] ||
    ({"整机样机":"robot","电脑":"laptop","核心模组":"sensor","研发设备":"arm"}[a.category]||"box");
  return `<svg class="device" aria-hidden="true" viewBox="0 0 64 64"><use href="/demo.svg#${key}"/></svg>`;
}
function assetName(a) {
  return `<button type="button" class="asset-name" data-op="card" data-ref="${esc(a.id)}">${device(a)}${show(a.name,a.id)}</button>`;
}
function panel(title,content,actions="",cls="") {
  return `<section class="panel ${cls}"><div class="section-head"><h2>${esc(title)}</h2>${actions}</div>${content}</section>`;
}
function empty(label="暂无记录",action="") {
  return `<div class="empty">${icon("box")}<span>${esc(label)}</span>${action}</div>`;
}
function table(heads,rows,blank,cls="") {
  return rows.length ? `<div class="table-wrap"><table class="${cls}"><thead><tr>${heads.map(h=>`<th scope="col">${h}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(row=>`<tr>${row.map((cell,i)=>`<td data-label="${heads[i]}">${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : (blank || empty());
}
function segments(key,options,current) {
  return `<div class="segments">${Object.entries(options).map(([value,label]) =>
    `<button type="button" data-segment="${key}" data-value="${esc(value)}" aria-pressed="${current===value}">${esc(label)}</button>`).join("")}</div>`;
}
function metric(name,n,unit,detail,sym,tone,filter) {
  return `<button class="metric" data-filter="${filter}"><span class="metric-icon ${tone}">${icon(sym)}</span>
    <span>${name}</span><strong>${n}<small>${unit}</small></strong><span class="hint">${esc(detail)}</span></button>`;
}
function metrics() {
  const assets=active(), checked=assets.filter(a=>a.verify==="已核验").length;
  const moves=pending(), issues=openIssues(), late=issues.filter(i=>i.kind.endsWith("逾期") || (i.due&&i.due<today())).length;
  return `<div class="metrics">
    ${metric("在册资产",assets.length,"件",`在用 ${assets.filter(a=>a.state==="在用").length} 件 · 闲置 ${assets.filter(a=>a.state==="闲置").length} 件`,"box","blue","all")}
    ${metric("已核验资产",checked,"件",assets.length ? `核验率 ${Math.round(checked/assets.length*1000)/10}%` : "暂无在册资产","check","green","checked")}
    ${metric("待确认流转",moves.length,"笔",`涉及 ${unique(moves.map(m=>m.owner)).length} 位接收人`,"move","violet","pending")}
    ${metric("未结异常",issues.length,"项",`已逾期 ${late} 项 · 未分派 ${issues.filter(i=>!i.owner).length} 项`,"alert","amber","open")}
  </div>`;
}
function distribution() {
  const assets=active(), n=assets.length;
  const colors=["#3768f5","#28b9b0","#926bf1","#f6ac45","#73b9fb"];
  const list=unique(assets.map(a=>a[chart])).map(name=>({name,count:assets.filter(a=>a[chart]===name).length})).sort((a,b)=>b.count-a.count);
  let offset=0;
  const series=list.map(({name,count},i)=>{
    const part=count*100/n;
    const arc=`<circle cx="100" cy="100" r="82" fill="none" stroke="${colors[i]}" stroke-width="25" pathLength="100"
      transform="rotate(-90 100 100)" stroke-dasharray="${part-(list.length===1?0:0.55)} 100" stroke-dashoffset="${-offset}"><title>${esc(name)} ${count} 件</title></circle>`;
    offset+=part;
    return {arc,legend:`<button data-slice="${esc(name)}"><svg width="10" height="10" aria-hidden="true"><rect width="10" height="10" rx="3" fill="${colors[i]}"/></svg>
      <span>${esc(name)}</span><b>${count}</b><small>${(part).toFixed(1)}%</small></button>`};
  });
  const donut=`<div class="distribution"><div class="donut"><svg viewBox="0 0 200 200" role="img" aria-label="在册资产分布">${series.map(s=>s.arc).join("")}</svg>
    <div><strong>${n}</strong><small>在册资产</small></div></div><div class="legend">${series.map(s=>s.legend).join("")}</div></div>`;
  return panel("资产分布",n ? donut : empty("登记后可查看分类占比"),segments("chart",{category:"按类别",state:"按状态"},chart),"chart");
}
function issueAction(i) {
  if(i.state==="已处理")return "";
  const a=getAsset(i.ref);
  if(i.id.startsWith("MATCH-"))return btn("匹配实物","match",i.ref);
  if(i.id.startsWith("COUNT-"))return btn("复核差异","resolve",i.id.slice(6));
  if(i.id.startsWith("VERIFY-"))return btn("去核验","verify",a.id);
  if(!a)return "";
  const m=pending().find(m=>m.asset===a.id);
  if(m)return btn("查看流转","confirm",m.id);
  if(i.id.startsWith("RETURN-")&&["在用","闲置"].includes(a.state))return btn("退还原主","return",a.id);
  return btn(a.state==="借出"?"登记归还":a.state==="维修"?"维修返还":"指定保管人","move",a.id);
}
function tasks() {
  const kinds={"权属归还逾期":["clock","red"],"借出逾期":["clock","red"],"权属即将到期":["clock","amber"],"即将到期":["clock","amber"],"盘点差异":["count","amber"],
    "缺保管人":["user","violet"],"待核验":["box","blue"],"待匹配采购线索":["doc","cyan"]};
  const rank=i=> Object.keys(kinds).indexOf(i.kind);
  const issues=openIssues().sort((a,b)=>rank(a)-rank(b));
  const rows=[...new Set([...unique(issues.map(i=>i.kind)).map(kind=>issues.find(i=>i.kind===kind)),...issues])].slice(0,4);
  const html=rows.map(i=>{
    const [sym,tone]=kinds[i.kind]||["alert","amber"];
    const record=getAsset(i.ref)||take(state.leads,i.ref);
    return `<div class="task"><span class="task-icon ${tone}">${icon(sym)}</span>
      <div><strong>${esc(i.kind)}</strong><span>${esc(record?.name||i.ref)}<small> · ${esc(i.ref)}</small></span></div>
      ${issueAction(i)}</div>`;
  }).join("");
  return panel("优先待办",html?`<div class="tasks">${html}</div>`:empty("暂时没有未结异常"),go("issues","查看全部"),"priorities");
}
function assetTable(rows,brief=false) {
  const heads=["资产名称","类别","所属部门","保管人","存放位置","实物状态","核验状态","操作"];
  return table(heads, rows.map(a=>[
    assetName(a),esc(a.category),esc(a.dept),owner(a.owner),esc(a.location),pill(a.state),pill(a.verify),
    `<div class="row-actions">${btn("详情","card",a.id)}${brief || archived(a) ? "" :
      a.verify==="待核验" ? btn("核验","verify",a.id) : pending().some(m=>m.asset===a.id) ? btn("查看流转","confirm",pending().find(m=>m.asset===a.id).id) : btn("流转","move",a.id)}</div>`
  ]),state.assets.length?empty("没有符合条件的资产",btn("清空筛选","clear")):empty("还没有资产",btn("登记第一件资产","asset")),"assets");
}
function home() {
  return metrics()+`<div class="overview">${distribution()}${tasks()}</div>`+
    panel("最近登记",assetTable(reverse(state.assets).slice(0,5),true),go("assets","全部资产"));
}
function filterSelect(key,label,options) {
  return `<select aria-label="${label}" data-select="${key}"><option value="">${label}</option>${options.map(v=>
    `<option${filters[key]===v?" selected":""} value="${esc(v)}">${esc(v)}</option>`).join("")}</select>`;
}
function matches(a,q) {
  return [a.id,a.serial,a.name,a.model,a.location,a.owner,a.dept,a.category].join(" ").toLowerCase().includes(q.trim().toLowerCase());
}
function filteredAssets() {
  return reverse(state.assets).filter(a=>matches(a,filters.q)&&["state","category","dept","verify"].every(k=>!filters[k]||filters[k]===a[k])&&
    (!filters.active||!archived(a)));
}
function ledger() {
  return `<section class="panel"><div class="filters">
    <label class="search">${icon("search")}<input id="query" type="search" placeholder="搜索名称、编号、序列号…" aria-label="搜索台账" value="${esc(filters.q)}"></label>
    ${filterSelect("category","全部类别",unique(state.assets.map(a=>a.category)))}
    ${filterSelect("dept","全部部门",unique(state.assets.map(a=>a.dept)))}
    ${filterSelect("state","全部状态",["在用","闲置","借出","维修","退货","已退还"])}
    ${filterSelect("verify","核验状态",["待核验","已核验"])}
    ${btn("重置","clear")}</div>
    <div id="ledger-rows">${ledgerRows()}</div></section>`;
}
function ledgerRows() {
  const rows=filteredAssets();
  return `<div class="result-count">${filters.active?"仅在册 · ":""}共 ${rows.length} 件资产</div>${assetTable(rows)}`;
}
function leadsView() {
  return panel("采购与报销明细",table(["单号 / 明细行","品名","原币行金额","匹配进度","已关联资产","操作"],reverse(state.leads).map(l=>[
    `<div class="cell">${btn(l.document+" / "+l.line,"receipt",l.id)}<small>${esc(l.source)} · ${esc(l.id)}</small></div>`,esc(l.name),l.amount==null?'<span class="muted">待核实</span>':esc(`${l.currency} ${l.amount}`),
    `${l.links.length} / ${l.quantity} 件`,l.links.map(id=>btn(id,"card",id)).join(" ")||"—",
    l.links.length<l.quantity?btn("匹配实物","match",l.id):pill("已匹配")
  ]),empty("暂无单据，可手动录入或导入 CSV")),btn("下载导入模板","template","","link","export"));
}
function moveView() {
  const rows=reverse(state.moves).filter(m=>mode==="all"||m.state==="待确认");
  return panel("流转记录",table(["资产名称","类型 / 单号","发起人","接收人 / 目标位置","计划归还","状态","操作"],rows.map(m=>[
    assetName(getAsset(m.asset)),show(m.kind,m.id),esc(m.issued),show(m.owner,m.location),esc(m.due||"—"),pill(m.state),
    m.state==="待确认"?`<div class="row-actions">${btn("接收确认","confirm",m.id)}${btn("撤回","cancel",m.id,"subtle")}</div>`:btn("详情","movement",m.id)
  ]),empty(mode==="all"?"暂无流转记录":"没有待确认的流转")),segments("mode",{all:"全部",pending:"待确认"},mode));
}
function countsView() {
  return panel("盘点明细",table(["资产名称","盘点批次","盘点人 / 账面位置","实盘结果","复核情况","操作"],reverse(state.counts).map(c=>[
    assetName(getAsset(c.asset)),esc(c.batch),show(c.by,c.snapshot.location),pill(c.result),c.resolution?show(c.reviewer,c.resolution):
    c.result==="一致"?"无需复核":btn("复核差异","resolve",c.id),btn("查看依据","inspection",c.id)
  ]))) + panel("部门自查",table(["部门 / 批次","覆盖范围","提交人","自查状态","待处理事项","操作"],reverse(state.reviews).map(r=>[
    show(r.dept,r.batch),esc(r.scope),esc(r.by),pill(r.status),esc(r.blockers.join("；")||"—"),btn("自查详情","review-detail",r.id)
  ])));
}
function issuesView() {
  const rows=state.issue_view.filter(i=>mode==="all"||(mode==="open"?i.state!=="已处理":i.state==="已处理"));
  return panel("异常清单",table(["异常类型 / 说明","关联记录","处理人","截止日期","状态","操作"],rows.map(i=>[
    show(i.kind,i.detail),getAsset(i.ref)?btn(i.ref,"card",i.ref):esc(i.ref),show(i.owner||"未分派",i.note),
    `<span class="${i.due&&i.due<today()&&i.state!=="已处理"?"warning":""}">${esc(i.due||"—")}</span>`,pill(i.state),
    i.state==="已处理"?"—":`<div class="row-actions">${issueAction(i)}${btn(i.owner?"调整分派":"分派","issue",i.id,"subtle")}</div>`
  ]),empty("当前没有符合条件的异常")),segments("mode",{open:`未结 ${openIssues().length}`,closed:"已处理",all:"全部"},mode));
}
function auditView() {
  return panel("变更记录",table(["时间","操作人","动作","关联记录","依据","操作"],reverse(state.audit).map((a,i)=>[
    esc(fmt(a.at)),esc(a.actor),esc(titles[a.operation]||a.operation),esc(a.ref),esc(a.evidence||"—"),btn("前后对比","audit",state.audit.length-1-i)
  ]),empty("完成登记、核验等操作后，变更记录会显示在这里")));
}
