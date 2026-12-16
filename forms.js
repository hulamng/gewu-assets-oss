"use strict";

const titles = {
  asset:"登记资产", verify:"核验实物", lead:"录入采购线索", import:"导入采购线索", match:"匹配实物",
  move:"发起流转", confirm:"接收确认", cancel:"撤回申请", count:"登记盘点", resolve:"复核盘点差异",
  issue:"分派异常", review:"部门自查", persona:"切换演示操作人", card:"资产详情", audit:"操作明细",
  inspection:"盘点详情", movement:"流转详情", "review-detail":"自查详情", search:"搜索资产", help:"使用指南", receipt:"单据详情"
};
const isExternal = status => ["借入","租入","供应商试用"].includes(status);
const archived = a => ["退货","已退还"].includes(a.state);
const canMove = a => !archived(a) && !pending().some(m=>m.asset===a.id);
const hiddenField = (key,value) => `<input type="hidden" name="${key}" value="${esc(value)}">`;
const required = '<span class="star" aria-hidden="true">*</span>';
function field(key,label,value="",needed=false,placeholder="",type="text",full=false) {
  const attrs=`name="${key}" ${needed?"required":""} placeholder="${esc(placeholder)}"`;
  const input=type==="textarea" ? `<textarea ${attrs} maxlength="1000" rows="3">${esc(value)}</textarea>` :
    `<input type="${type}" ${attrs} value="${esc(value)}" maxlength="180">`;
  return `<label class="${full||type==="textarea"?"full":""}"><span>${label}${needed?required:""}</span>${input}</label>`;
}
function select(key,label,options,value="",needed=true) {
  return `<label><span>${label}${needed?required:""}</span><select name="${key}" ${needed?"required":""}>
    <option value="">${needed?"请选择":"无"}</option>${options.map(o=>{
      const [v,name]=Array.isArray(o)?o:[o,o];
      return `<option value="${esc(v)}" ${v===value?"selected":""}>${esc(name)}</option>`;
    }).join("")}</select></label>`;
}
const evidence = (label="操作依据",needed=true) => field("evidence",label,"",needed,"请填写可追溯的记录或凭证编号","textarea");
const section = name => `<h3 class="full">${esc(name)}</h3>`;
const pickList = assets => assets.map(a=>[a.id,`${a.id} · ${a.name}`]);
const info = pairs => `<dl class="full">${pairs.map(([key,value])=>`<div><dt>${esc(key)}</dt><dd>${esc(value||"—")}</dd></div>`).join("")}</dl>`;
const dataBlock = data => `<pre>${esc(JSON.stringify(data,null,2))}</pre>`;
const summary = a => `<div class="summary full">${device(a)}${show(a.name,a.id+" · "+a.dept)}${pill(a.state)}</div>`;
const crossLink = ids => ids.map(id=>btn(id,"card",id)).join(" ");
const actorInput = () => field("actor","操作人（演示姓名）",persona,true,"仅用于本机演示","text",true);
function moveKinds(a) {
  if(!a)return [];
  if(a.state==="借出")return ["归还"];
  if(a.state==="维修")return ["维修返还"];
  return isExternal(a.ownership) ? ["转交","借出","送修","退还原主"] : ["转交","借出","送修","退货"];
}
function movementInfo(m) {
  const a=getAsset(m.asset);
  return summary(a)+info([["流转类型",m.kind],["流转单",m.id],["发起人",m.issued],["接收人",m.owner],
    ["原位置",m.previous?.location|| (m.state==="待确认"?a.location:"")],["目标位置",m.location],["计划归还",m.due],["流转依据",m.evidence],
    ...(m.handled?[["处理人",m.handled],["处理时间",fmt(m.handledAt)]]:[])]);
}
function matchHints(lead,candidates) {
  const normalize=value=>(value||"").normalize("NFKC").toLowerCase().replace(/\s+/g,"");
  const name=normalize(lead.name);
  const reference=name+" "+normalize(lead.evidence);
  const scored=candidates.map(a=>{
    const serial=normalize(a.serial),model=normalize(a.model),product=normalize(a.name);
    if(serial.length>=4&&reference.includes(serial))return [a,3,"单据提到序列号"];
    if(model.length>=3&&reference.includes(model))return [a,2,"单据提到型号"];
    if(product.length>=2&&name.length>=2&&(name.includes(product)||product.includes(name)))return [a,1,"品名相近"];
    return [a,0,""];
  }).filter(([,score])=>score).sort((a,b)=>b[1]-a[1]);
  if(!scored.length)return "";
  return section("可能匹配的实物")+ `<div class="full suggestions">${scored.slice(0,3).map(([a,,reason])=>
    `<div class="event">${device(a)}${show(a.name+" · "+a.id,[reason,a.serial||a.model,a.location].filter(Boolean).join(" · "))}${btn("选用","choose",a.id)}</div>`
  ).join("")}</div>`;
}
function cardInfo(a) {
  const leads=state.leads.filter(l=>l.links.includes(a.id));
  const parts=state.assets.filter(p=>p.parent===a.id);
  const moves=reverse(state.moves.filter(m=>m.asset===a.id));
  const counts=reverse(state.counts.filter(c=>c.asset===a.id));
  const timeline=[
    ...moves.map(m=>[m.at,m.kind,m.state,`${m.issued} → ${m.owner} · ${m.location}`,m.state==="待确认"?"confirm":"movement",m.id]),
    ...counts.map(c=>[c.at,"盘点",c.result,`${c.batch} · ${c.by}`,"inspection",c.id])
  ].sort((a,b)=>String(b[0]||"").localeCompare(a[0]||""));
  return summary(a)+info([
    ["品牌型号",a.model],["序列号",a.serial],["当前保管人",a.owner||"待认领"],["存放位置",a.location],
    ["类别",a.category],["登记来源",a.track],["权属",a.ownership],["核验状态",a.verify],
    ...(a.due?[["借出归还日",a.due]]:[]),...(isExternal(a.ownership)?[["对方单位",a.counterparty],["应退还日期",a.return_by]]:[]),
    ["实物依据",a.evidence]
  ])+(a.parent||parts.length?section("整机与部件")+`<div class="full">${a.parent?"所属整机 "+crossLink([a.parent]):""} ${parts.length?"已关联部件 "+crossLink(parts.map(x=>x.id)):""}</div>`:"")+
  section("采购单据")+`<div class="full">${leads.length?leads.map(l=>btn(`${l.document} · ${l.name}`,"receipt",l.id)).join(" "):"暂无匹配单据"}</div>`+
  (timeline.length?section("流转与盘点")+`<div class="full">${timeline.map(([at,kind,status,detail,op,id])=>
    `<div class="event">${show(kind+" · "+status,[at?fmt(at):"",detail].filter(Boolean).join(" · "))}${btn(op==="confirm"?"接收确认":"查看",op,id)}</div>`).join("")}</div>`:"");
}
function showModal(op,ref="",returning=false) {
  const modal=$("modal"), body=$("fields"), actions=$("form-actions");
  let html="", note="", submit="保存", buttons="", form=true;
  const a=getAsset(ref);
  const m=take(state.moves,ref);
  const c=take(state.counts,ref);
  const lead=take(state.leads,ref);
  switch(op) {
    case "asset":
      note="新卡先进入待核验。保管人未知可留空，系统会生成认领待办。";
      html=field("name","资产名称","",true,"例如，双臂协作样机")+select("category","资产类别",["电脑","研发设备","核心模组","整机样机","其他"])+
        field("model","品牌型号")+field("serial","序列号","",false,"有铭牌时填写")+
        field("dept","所属部门","",true)+field("location","存放位置","",true,"具体到房间、柜位")+
        field("owner","当前保管人","",false,"未知可留空")+select("state","实物状态",["在用","闲置"],"在用")+
        select("track","登记来源",["存量清查","新增登记"],"新增登记")+select("ownership","权属",["待核实","公司购买","自制","租入","借入","供应商试用","个人所有"],"待核实")+
        field("counterparty","对方单位")+field("return_by","应退还日期","",false,"","date")+
        select("parent","所属整机",pickList(active().filter(t=>t.category==="整机样机")),"",false)+field("evidence","登记依据","",false,"如铭牌、照片编号");
      submit="保存登记"; break;
    case "verify":
      note="核对实物和铭牌后提交。保管责任的变更需另行发起流转。";
      html=hiddenField("asset",ref)+summary(a)+info([["序列号",a.serial],["登记依据",a.evidence]])+evidence("实物核验依据");
      submit="确认核验"; break;
    case "lead":
      note="按单据明细录入。未知金额留空，不自动分配金额或创建资产。";
      html=field("source","来源系统","",true)+field("document","单据号","",true)+field("line","明细行号","1",true)+
        field("name","品名","",true)+field("quantity","数量","1",true,"","number")+select("currency","原币",["CNY","USD","EUR","HKD","JPY"],"CNY")+
        field("amount","行金额","",false,"未知留空")+field("evidence","单据参考")+field("purchaser","采购人")+field("claimant","报销人")+field("receiver","收货人");
      break;
    case "import":
      note="仅导入采购线索。相同明细自动跳过，内容冲突或格式错误时整批不写入。请使用 UTF-8 CSV，最多 1,000 行。";
      html=`<div class="full file-box">${icon("import")}<label>选择采购 CSV 文件<input name="file" required type="file" accept=".csv,text/csv"></label>
        ${btn("下载 CSV 模板","template","","link","export")}</div>`; submit="开始导入"; break;
    case "receipt":
      form=false;
      html=info([["单据号",lead.document],["明细行号",lead.line],["品名",lead.name],["来源系统",lead.source],["数量",String(lead.quantity)],
        ["原币行金额",lead.amount==null?"待核实":`${lead.currency} ${lead.amount}`],["采购人",lead.purchaser],["报销人",lead.claimant],["收货人",lead.receiver],["单据参考",lead.evidence]])+
        section("已匹配资产")+`<div class="full">${crossLink(lead.links)||"暂无匹配"}</div>`;
      if(lead.links.length<lead.quantity)buttons=btn("匹配实物","match",ref,"primary");break;
    case "match": {
      const candidates=active().filter(t=>t.verify==="已核验"&&!lead.links.includes(t.id));
      html=info([["品名",lead.name],["单号 / 行号",`${lead.document} / ${lead.line}`],["已匹配",`${lead.links.length} / ${lead.quantity} 件`],["单据参考",lead.evidence]]);
      note="仅列出尚未关联本明细的已核验在册实物。匹配不复制金额。";
      if(candidates.length){html+=matchHints(lead,candidates)+select("asset","选择实物",pickList(candidates))+hiddenField("lead",ref)+evidence("匹配依据");submit="确认匹配";}
      else {form=false;html+=`<p class="full">暂无符合条件的实物，请先到资产台账核验。</p>`;buttons=go("assets","前往台账");}
      break;
    }
    case "move": {
      const options=state.assets.filter(canMove);
      if(!options.length){form=false;html=empty("当前没有可以发起流转的资产");break;}
      note="接收人确认前，原保管人、位置及实物状态保持不变。发起人与接收人需不同。";
      html=select("asset","资产",pickList(options),ref)+`<div id="kinds"></div><div id="from" class="full"></div>`+
        field("owner","目标责任人","",true,"接收确认时使用此姓名")+field("location","目标位置","",true)+
        field("due","计划归还日","",true,"","date")+evidence("流转依据");
      submit="提交流转";break;
    }
    case "confirm":case "cancel":case "movement":
      html=hiddenField("move",ref)+movementInfo(m);
      if(op==="movement"){form=false;break;}
      note=op==="confirm"?`请由接收人「${m.owner}」确认。确认后将更新资产卡。`:`仅发起人「${m.issued}」可撤回，资产卡保持不变。`;
      submit=op==="confirm"?"确认接收":"确认撤回";break;
    case "count":
      note="系统会保留当前资产快照。登记差异后需另一人复核，资产卡不会被直接改写。";
      if(!active().length){form=false;html=empty("需要先登记一件资产",btn("登记资产","asset"));break;}
      html=select("asset","盘点资产",pickList(active()),ref)+field("batch","盘点批次","",true,"例如，月度抽盘")+
        select("result","实盘结果",["一致","位置或责任不符","未找到","待复核"])+evidence("现场依据");submit="保存盘点";break;
    case "resolve":case "inspection":
      html=summary(c.snapshot)+info([["盘点批次",c.batch],["盘点人",c.by],["盘点时位置",c.snapshot.location],["盘点时保管人",c.snapshot.owner],
        ["实盘结果",c.result],["现场依据",c.evidence],...(c.resolution?[["复核人",c.reviewer],["复核结论",c.resolution]]:[])]);
      if(op==="inspection"){form=false;break;}
      note=`复核人须与盘点人「${c.by}」不同。复核结论不会直接改写资产卡。`;
      html+=hiddenField("count",ref)+evidence("处理结论与复核依据");submit="完成复核";break;
    case "issue": {
      const i=take(state.issue_view,ref);
      note=`${i.kind} · ${i.detail}`;
      html=hiddenField("issue",ref)+field("owner","处理人",i.owner,true)+field("due","截止日期",i.due,true,"","date")+
        field("note","处理说明",i.note,false,"请记录后续处理安排","textarea");submit="保存分派";break;
    }
    case "review": {
      const r=take(state.reviews,ref);
      note="按部门和批次检查资产、覆盖范围与异常分派。缺项会保留待核验记录，后续重要变更会提示重新复核。";
      if(!active().length){form=false;html=empty("暂无在册资产可供自查");break;}
      html=field("batch","盘点批次",r?.batch,true,"与盘点明细一致")+select("dept","部门",unique(active().map(t=>t.dept)),r?.dept)+
        field("scope","覆盖范围",r?.scope,true,"列明房间、区域和外部地点","text",true)+
        [["public","已检查公共区域与共享设备"],["external","已检查外借与外修设备"],["unclaimed","已排查无人认领的物品"]].map(([key,label])=>
          `<label class="check full"><input type="checkbox" name="${key}" value="yes">${label}</label>`).join("")+evidence("自查依据");
      submit="提交自查";break;
    }
    case "review-detail": {
      form=false; const r=take(state.reviews,ref);
      html=info([["盘点批次",r.batch],["部门",r.dept],["提交人",r.by],["状态",r.status],["覆盖范围",r.scope],["自查依据",r.evidence],
        ["已检查",r.covers.map(k=>({public:"公共区域",external:"外借与外修",unclaimed:"无人认领"}[k])).join("、")||"无"],["待处理事项",r.blockers.join("；")||"无"]]);
      if(r.blockers.length)buttons=btn("重新自查","review",r.id,"primary");break;
    }
    case "card":
      form=false;html=cardInfo(a);
      if(!archived(a))buttons=btn("登记盘点","count",a.id,"secondary")+
        (canMove(a)?btn("发起流转","move",a.id,"secondary"):btn("查看流转","confirm",pending().find(t=>t.asset===a.id).id,"secondary"))+
        (a.verify==="待核验"?btn("核验实物","verify",a.id,"primary"):"");
      break;
    case "audit": {
      form=false;const row=state.audit[Number(ref)];
      const diff=Object.keys(row.after).filter(key=>JSON.stringify(row.before?.[key])!==JSON.stringify(row.after[key]));
      html=info([["操作人",row.actor],["操作时间",fmt(row.at)],["动作",titles[row.operation]||row.operation],["编号",row.ref]])+
        `<div class="full">${diff.filter(k=>typeof row.after[k]!=="object").map(k=>
          `<div class="change">${esc(labels[k]||k)}<span>${esc(row.before?.[k]??"—")}</span>${icon("arrow")}<strong>${esc(row.after[k]??"—")}</strong></div>`).join("")}
          <details><summary>完整记录与依据</summary>${dataBlock({变更前:row.before,变更后:row.after,依据:row.evidence})}</details></div>`;
      break;
    }
    case "search":
      form=false;html=`<label class="search full">${icon("search")}<input id="lookup" type="search" placeholder="名称、编号、序列号、位置或保管人" aria-label="搜索资产" autofocus></label>
        <div class="full results" id="results"></div>`;break;
    case "persona":
      note="这里的姓名会预填在本机操作表单中，随时可以改动。试用版未启用身份认证。";
      submit="切换操作人";break;
    case "help":
      form=false;
      html=`<div class="guide full">
        <h3>01　登记一件实物</h3><p>填写名称、类别、部门和实际位置。可先留空保管人，待办会提醒你指定责任人。在资产详情中填写实物依据完成核验。</p>
        <h3>02　核对采购凭证</h3><p>从采购线索下载模板，导入模拟单据。未知金额留空。一行多件可逐件匹配，不会将总价重复记到每件资产上。</p>
        <h3>03　体验双人交接</h3><p>发起转交，填写另一位接收人。前往资产流转，打开接收确认，在操作人栏填入目标姓名，再确认变更。点右上角头像也能切换演示姓名。</p>
        <h3>04　完成部门自查</h3><p>用同一批次逐件盘点，差异交给另一位操作人复核。给未结异常指定处理人和期限后，提交部门自查。</p>
        <h3>数据保存在本机</h3><p>仅使用模拟资料。右上角刷新可获取最新结果。导出的 JSON 含资产、单据、操作历史和分派记录，妥善保管。系统未接入飞书、实名账号或财务系统。</p></div>`;
      break;
    default:return;
  }
  $("form-title").textContent=titles[op];$("error").hidden=true;
  $("note").textContent=note;$("note").hidden=!note;
  body.innerHTML=html+(form?actorInput():"");
  actions.innerHTML=form?`${btn("取消","close","","secondary")}<button type="submit" class="primary">${submit}</button>`:buttons;
  actions.hidden=!form&&!buttons;
  $("form").dataset.op=form?op:"";
  modal.dataset.op=op;
  if(!modal.open)modal.showModal();
  modal.querySelector(".modal-body").scrollTop=0;
  if(op==="search"){
    $("lookup").oninput=()=>searchResults($("lookup").value);
    $("lookup").focus();searchResults("");
  }
  if(op==="move")setupMove(ref,returning);
  if(op==="asset"){
    const own=$("form").elements.ownership;
    own.onchange=()=>{for(const key of ["counterparty","return_by"])toggleField(key,isExternal(own.value));};
    own.onchange();
  }
  if(op==="lead")$("form").elements.quantity.min="1";
}
const labels={id:"编号",name:"名称",category:"类别",model:"型号",serial:"序列号",dept:"部门",owner:"保管人 / 责任人",location:"位置",
  state:"状态",verify:"核验",evidence:"依据",due:"期限",track:"来源",ownership:"权属",asset:"资产",kind:"类型",issued:"发起人",handled:"处理人",
  at:"时间",handledAt:"处理时间",amount:"金额",quantity:"数量",note:"说明",resolution:"处理结论",reviewer:"复核人",status:"自查状态",batch:"批次",result:"结果",
  created:"新增",skipped:"跳过",source:"来源",document:"单据",line:"行号",by:"提交人",scope:"范围",currency:"原币",receiver:"收货人",claimant:"报销人",purchaser:"采购人"};
function toggleField(key,show) {
  const field=$("form").elements[key];
  field.disabled=!show;
  field.closest("label").hidden=!show;
}
function setupMove(ref,actionFromReturn) {
  const fields=$("form").elements;
  function update() {
    const a=getAsset(fields.asset.value);
    const types=moveKinds(a);
    const forReturn = ref===a?.id && actionFromReturn;
    $("kinds").innerHTML=select("kind","流转类型",types,forReturn&&types.includes("退还原主")?"退还原主":types[0]);
    $("from").textContent=a?`当前为${a.state} · ${a.owner||"待认领"} · ${a.location}`:"选择资产后可查看当前保管情况";
    fields.kind.onchange=()=>toggleField("due",fields.kind.value==="借出");
    fields.kind.onchange();
  }
  fields.asset.onchange=update;update();
}
function searchResults(q) {
  const rows=reverse(state.assets).filter(a=>matches(a,q));
  $("results").innerHTML=rows.slice(0,40).map(a=>
    `<div class="event">${assetName(a)}<small>${esc(a.owner||"待认领")} · ${esc(a.location)}</small>${pill(a.state)}</div>`).join("")||
    empty("没有匹配的资产");
  if(rows.length>40)$("results").insertAdjacentHTML("beforeend",`<small>共 ${rows.length} 件，显示前 40 件。输入更多关键词缩小范围。</small>`);
}
