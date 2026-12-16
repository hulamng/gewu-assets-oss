"use strict";

let state, view="home", mode="all", chart="category", filters={q:""}, busy=false;
let persona=sessionStorage.getItem("demo-name")||"演示管理员";
const views={home,assets:ledger,leads:leadsView,moves:moveView,counts:countsView,issues:issuesView,audit:auditView};
const modal=$("modal");
const mobile=matchMedia("(max-width: 780px)");
const fullExport=btn("导出数据","export","","secondary","export");
const addAsset=btn("登记资产","asset","","primary","plus");
const actions={
  home:fullExport+addAsset,assets:btn("导出台账","csv","","secondary","export")+addAsset,
  leads:btn("导入 CSV","import","","secondary","import")+btn("录入线索","lead","","primary","plus"),
  moves:btn("发起流转","move","","primary","plus"),counts:btn("部门自查","review","","secondary","count")+btn("登记盘点","count","","primary","plus"),
  issues:btn("查看流转","toMoves","","secondary","move"),audit:fullExport
};
const destinations={asset:"assets",verify:"assets",import:"leads",lead:"leads",match:"leads",move:"moves",confirm:"moves",cancel:"moves",
  count:"counts",review:"counts",resolve:"counts",issue:"issues"};

let toastTimer;
function notify(message,bad=false) {
  clearTimeout(toastTimer);
  $("toast").textContent=message;
  $("toast").className=bad?"bad":"";
  $("toast").hidden=false;
  toastTimer=setTimeout(()=>$("toast").hidden=true,bad?7000:3000);
}
function render() {
  const count=openIssues().length;
  $("nav").innerHTML=Object.entries(pages).map(([key,[title,sym]])=>{
    const group={home:"工作空间",counts:"核查与追踪"}[key];
    const n=key==="issues"?count:key==="moves"?pending().length:0;
    return `${group?`<div class="group">${group}</div>`:""}<a href="#${key}" aria-current="${key===view?"page":"false"}">${icon(sym)}${title}${n?`<small class="${key}">${n}</small>`:""}</a>`;
  }).join("");
  $("persona").innerHTML=`<span class="avatar">${esc(persona==="演示管理员"?"管":Array.from(persona)[0])}</span><span>${esc(persona)}</span>${icon("down")}`;
  $("bell").classList.toggle("marked",count>0);
  $("crumb").textContent=$("title").textContent=pages[view][0];
  document.title=`${pages[view][0]} · 格物资产`;
  $("actions").innerHTML=actions[view];
  $("content").innerHTML=views[view]();
  $("content").setAttribute("aria-busy","false");
}
function closeNav(){
  document.body.classList.remove("nav-open");
  $("scrim").hidden=true;
}
function route(page,options={},push=true) {
  closeNav();
  if(modal.open)modal.close();
  view=Object.hasOwn(views,page)?page:"home";
  if(push&&location.hash!==`#${view}`)history.pushState(null,"",`#${view}`);
  mode=options.mode||(view==="issues"?"open":"all");
  filters={q:"",...options.filters};
  if(state)render();
  window.scrollTo(0,0);
}
async function refresh() {
  const response=await fetch("/api/state",{cache:"no-store"});
  if(!response.ok)throw Error("无法读取台账，请检查本地服务");
  state=await response.json();
  render();
}
function saveFile(text,name,type) {
  const url=URL.createObjectURL(new Blob([text],{type}));
  const link=document.createElement("a");
  link.href=url;link.download=name;
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),3000);
}
function exportLedger() {
  const cols={id:"资产编号",name:"资产名称",category:"类别",model:"品牌型号",serial:"序列号",owner:"保管人",dept:"所属部门",location:"存放位置",
    state:"实物状态",verify:"核验状态",ownership:"权属",track:"登记来源",parent:"所属整机",due:"借出归还日",counterparty:"对方单位",return_by:"应退还日期"};
  const quote=value=>{
    const text=String(value??"");
    return `"${/^[\s]*[=+\-@]/.test(text)?"'":""}${text.replaceAll('"','""')}"`;
  };
  const lines=[Object.values(cols),...filteredAssets().map(a=>Object.keys(cols).map(k=>a[k]))];
  saveFile("\ufeff"+lines.map(row=>row.map(quote).join(",")).join("\r\n"),`资产台账-${today()}.csv`,"text/csv;charset=utf-8");
}
function dispatch(op,ref) {
  switch(op) {
    case "close": modal.close();break;
    case "choose":
      $("form").elements.asset.value=ref;
      $("form").elements.evidence.focus();
      break;
    case "clear":filters={q:""};render();break;
    case "toMoves":route("moves");break;
    case "return":showModal("move",ref,true);break;
    case "template":saveFile("\ufeff来源系统,单据号,明细行号,品名,数量,行金额,原币,单据参考\r\n","采购线索模板.csv","text/csv;charset=utf-8");break;
    case "csv":exportLedger();break;
    case "export":{
      const {token,...data}=state;
      saveFile(JSON.stringify(data,null,2),`格物资产-${today()}.json`,"application/json");break;
    }
    default:showModal(op,ref);
  }
}
document.addEventListener("click",e=>{
  const b=e.target.closest("button,a");
  if(!b||!state||busy)return;
  if(b.tagName==="A"&&b.hash){
    e.preventDefault();route(b.hash.slice(1));return;
  }
  const {page,op,ref,segment,value,slice,filter}=b.dataset;
  if(page)route(page);
  else if(op){closeNav();dispatch(op,ref);}
  else if(segment){
    if(segment==="mode")mode=value;
    if(segment==="chart")chart=value;
    render();
  } else if(slice)route("assets",{filters:{[chart]:slice,active:true}});
  else if(filter==="pending")route("moves",{mode:"pending"});
  else if(filter==="open")route("issues");
  else if(filter)route("assets",{filters:{active:true,verify:filter==="checked"?"已核验":""}});
});
$("content").addEventListener("input",e=>{
  if(e.target.id==="query"){filters.q=e.target.value;$("ledger-rows").innerHTML=ledgerRows();}
});
$("content").addEventListener("change",e=>{
  const key=e.target.dataset.select;
  if(!key)return;
  filters[key]=e.target.value;
  if(key==="state"&&["退货","已退还"].includes(filters.state))filters.active=false;
  $("ledger-rows").innerHTML=ledgerRows();
});
$("close").onclick=()=>{if(!busy)modal.close();};
$("scrim").onclick=closeNav;
$("toggle").onclick=()=>{
  if(mobile.matches)$("scrim").hidden=!document.body.classList.toggle("nav-open");
  else document.body.classList.toggle("folded");
};
mobile.addEventListener("change",closeNav);
modal.addEventListener("cancel",e=>{if(busy)e.preventDefault();});
window.addEventListener("popstate",()=>route(location.hash.slice(1),{},false));
document.addEventListener("keydown",e=>{
  if(e.key==="Escape")closeNav();
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"&&state&&!modal.open){
    e.preventDefault();showModal("search");
  }
});
$("refresh").onclick=async()=>{
  const control=$("refresh");control.disabled=true;
  try{await refresh();notify("台账已刷新");}
  catch{notify("无法刷新，请检查本地服务",true);}
  finally{control.disabled=false;}
};
async function post(op,payload) {
  const response=await fetch(`/api/${op}`,{method:"POST",headers:{"Content-Type":"application/json","X-Asset-Token":state.token},
    body:JSON.stringify(payload)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||"提交失败");
  return result;
}
$("form").addEventListener("submit",async e=>{
  e.preventDefault();
  const form=e.currentTarget;
  const op=form.dataset.op;
  if(!op||busy)return;
  const submit=form.querySelector('button[type="submit"]');
  busy=true;submit.disabled=true;$("error").hidden=true;
  try {
    const data=Object.fromEntries(new FormData(form));
    data.actor=data.actor.trim();
    if(!data.actor)throw Error("请填写操作人姓名");
    if(op==="persona"){
      sessionStorage.setItem("demo-name",data.actor);persona=data.actor;
      modal.close();render();notify("已切换演示操作人");return;
    }
    if(op==="import"){
      if(data.file.size>2*1024*1024)throw Error("请拆分文件，单次请求上限为 2 MiB");
      try{data.csv=new TextDecoder("utf-8",{fatal:true}).decode(await data.file.arrayBuffer());}
      catch{throw Error("文件读取失败，请使用 UTF-8 编码的 CSV");}
      delete data.file;
    }
    const result=await post(op,data);
    modal.close();
    route(destinations[op]);
    try{await refresh();}
    catch{notify(`已保存 ${result.id}，请刷新后查看最新记录`,true);return;}
    const message=op==="import"?`已导入 ${result.created} 条，跳过重复 ${result.skipped} 条`:
      op==="review"?`自查结果 · ${take(state.reviews,result.id).status}`:`${titles[op]}已保存 · ${result.id}`;
    notify(message);
  } catch(err) {
    $("error").textContent=err instanceof TypeError?"未能确认写入结果，请检查连接并刷新台账后再操作":err.message;
    $("error").hidden=false;$("error").scrollIntoView({block:"nearest"});
  } finally {busy=false;submit.disabled=false;}
});
route(location.hash.slice(1),{},false);
refresh().catch(()=>{
  $("content").textContent="无法读取台账，请检查本地服务后点击右上角刷新。";
  $("content").setAttribute("aria-busy","false");
});
