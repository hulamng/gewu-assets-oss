"use strict";

// Optional end-to-end test. Each run starts its own temporary Python server.
const {chromium, webkit}=require("playwright");
const {spawn}=require("node:child_process");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const assert=require("node:assert/strict");
const {once}=require("node:events");

async function run(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"gewu-ui-"));
  const engine=process.argv[2]||"chromium";
  const empty=process.argv.includes("--empty");
  const server=spawn("python3",["server.py","--port","0","--no-open","--db",path.join(dir,"demo.sqlite3"),...(empty?["--empty"]:[])],{cwd:__dirname,stdio:["ignore","pipe","ignore"]});
  let browser,page;
  const errors=[];
  const snap=async name=>{
    if(process.env.SNAPSHOTS&&engine!=="webkit")await page.screenshot({path:path.join(process.env.SNAPSHOTS,`${engine}-${name}.png`),fullPage:true});
  };
  try{
    const [ready]=await Promise.race([once(server.stdout,"data"),once(server,"exit").then(()=>{throw Error("Server unavailable");})]);
    const url=ready.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)[0];
    browser=await (engine==="webkit"?webkit:chromium).launch(engine==="chrome"?{channel:"chrome"}:{});
    page=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true});
    page.setDefaultTimeout(4200);
    page.on("pageerror",e=>errors.push(e.message));
    page.on("console",m=>{if(m.type()==="error"&&!m.text().includes("400"))errors.push(m.text());});
    const at=sel=>page.locator(sel);
    const open=async key=>{
      await at(`nav a[href="#${key}"]`).click();
      await at(`nav a[href="#${key}"][aria-current="page"]`).waitFor({state:"attached"});
    };
    const act=async (op,ref="",scope="")=>at(`${scope} button[data-op="${op}"]${ref?`[data-ref="${ref}"]`:""}`).first().click();
    const fill=async (k,v)=>at(`#form [name="${k}"]`).fill(v);
    const select=async (k,v)=>at(`#form [name="${k}"]`).selectOption(v);
    const close=async()=>at("#close").click();
    const submit=async (ok=true)=>{
      const saved=ok?page.waitForResponse(r=>r.url().endsWith("/api/state")):null;
      await at('#form button[type="submit"]').click();
      if(!ok)return at("#error").waitFor();
      await saved;
      await at("#modal").waitFor({state:"hidden"});
    };
    const widthOK=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,"page overflows viewport");
    await page.goto(url);
    await at(".metrics").waitFor();
    assert.equal(await at(".metric strong").first().textContent(),empty?"0件":"18件");
    await snap(empty?"empty":"home");
    if(process.argv.includes("--preview"))return;
    await act("asset");
    await fill("name","联调相机 <一>");await fill("dept","临时测试部");await fill("location","实验室 C");await fill("owner","小北");
    await select("category","核心模组");await fill("serial","UI-001");await select("ownership","借入");
    await fill("counterparty","演示单位");await fill("return_by","2025-01-01");
    await snap("register");await submit();
    const id=empty?"A-0001":"A-0019";
    const row=page.locator("tr").filter({hasText:"联调相机 <一>"});
    await row.waitFor();
    await act("verify",id);await fill("evidence","演示铭牌");await submit();
    await row.getByText("已核验").waitFor();
    await act("card",id);await act("move",id,"#modal");
    await fill("owner","小南");await fill("location","测试场 C");await fill("evidence","演示交接单");
    await submit();await at("#content .asset-name").first().waitFor();
    await act("card",id);assert.match(await at("#fields").innerText(),/小北/);await close();
    const mid=empty?"M-0001":"M-0003";
    await act("confirm",mid);await fill("actor","错误接收人");await submit(false);
    assert.match(await at("#error").innerText(),/目标责任人/);
    await fill("actor","小南");await submit();await page.reload();await at(".panel").first().waitFor();
    await act("card",id);assert.match(await at("#fields").innerText(),/小南/);assert.match(await at("#fields").innerText(),/测试场 C/);await close();
    await open("leads");
    if(!empty){
      await act("match","L-0001");
      await act("choose","A-0001");
      assert.equal(await at('#fields select[name="asset"]').inputValue(),"A-0001");
      await close();
      await act("receipt","L-0001");
      assert.match(await at("#fields").innerText(),/暂无匹配/);
      await close();
    }
    const csv="来源系统,单据号,明细行号,品名,数量,行金额,原币,单据参考\r\n演示,TEST,1,联调设备,1,,CNY,收货单";
    for(let n=0;n<2;n++){
      await act("import");await at('input[type="file"]').setInputFiles({name:"leads.csv",mimeType:"text/csv",buffer:Buffer.from(csv)});
      await submit();await at("#toast").filter({hasText:`已导入 ${1-n} 条`}).waitFor();
    }
    const lead=empty?"L-0001":"L-0005";
    await act("match",lead);await select("asset",id);await fill("evidence","模拟对账");await submit();
    await at("#content").getByText("待核实").first().waitFor();
    await act("receipt",lead);await at("#fields").getByText(id).waitFor();await close();
    await open("assets");await at("#query").fill("UI-001");assert.equal(await at("tbody tr").count(),1);
    await act("card",id);await act("count",id,"#modal");
    await fill("batch","演练");await select("result","未找到");await fill("evidence","模拟查找");await submit();
    await act("resolve",empty?"C-0001":"C-0004");await fill("evidence","已找到");await submit(false);await fill("actor","独立复核人");await submit();
    await open("issues");await act("issue","RETURN-"+id);await fill("owner","小南");await fill("due","2027-01-02");await submit();
    await open("counts");await act("review");await fill("batch","演练");await select("dept","临时测试部");await fill("scope","测试场 C");await fill("evidence","覆盖记录");
    for(const k of ["public","external","unclaimed"])await at(`[name="${k}"]`).check();
    await submit();await page.getByText("已提交（含待办）",{exact:true}).waitFor();
    await open("assets");await act("card",id);await snap("detail");await close();
    await open("home");await act("search");await at("#lookup").fill("UI-001");await act("card",id,"#results");await close();
    const download=page.waitForEvent("download");await act("export");
    const data=JSON.parse(fs.readFileSync(await (await download).path(),"utf8"));
    assert(!Object.hasOwn(data,"token"));assert.equal(data.assets.at(-1).owner,"小南");
    if(!empty){
      await at('[data-segment="chart"][data-value="state"]').click();await at('[data-slice="借出"]').click();
      assert.equal(await at("tbody tr").count(),2);
    }
    for(const width of [1280,1024,768,390,350]){
      await page.setViewportSize({width,height:844});
      for(const key of ["home","assets","moves","counts","leads","issues","audit"]){
        if(width<=780)await at("#toggle").click();
        await open(key);await widthOK();
        if((width===390&&["home","assets"].includes(key))||(width===1024&&key==="home"))await snap(key+width);
      }
      await act("audit");await widthOK();await close();
    }
    // Complete the external return on the narrowest layout.
    await at("#toggle").click();await open("issues");
    await act("return",id);
    assert.equal(await at('#fields [name="kind"]').inputValue(),"退还原主");
    await fill("owner","演示接收员");await fill("location","原单位");await fill("evidence","交接签收单");
    await widthOK();await submit();
    await act("confirm",empty?"M-0002":"M-0004");await fill("actor","演示接收员");await submit();
    await at("#toggle").click();await open("counts");
    await at("#content").getByText("需重新复核",{exact:true}).waitFor();
    await at("#toggle").click();await open("home");
    assert.equal(await at(".metric strong").first().textContent(),empty?"0件":"18件");
    await at("#content").getByText("已退还",{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    console.log("PASS",engine,empty?"empty":"seeded");
  } catch(e){
    console.error(errors);
    if(page){console.error((await page.locator("body").innerText()).slice(-1000));await snap("failure");}
    throw e;
  } finally{
    await browser?.close();
    if(server.exitCode===null){server.kill();await once(server,"exit");}
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
