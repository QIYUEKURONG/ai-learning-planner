import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";

const testData = mkdtempSync(path.join(tmpdir(), "pi-compression-test-"));
process.env.APP_DATA_DIR = testData;
registerHooks({ resolve(specifier, context, nextResolve) {
  let candidate;
  if (specifier.startsWith("@/")) candidate = path.resolve("src", specifier.slice(2));
  else if (specifier.startsWith(".") && context.parentURL?.startsWith(pathToFileURL(path.resolve("src")).href)) {
    candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
  }
  if (candidate) {
    if (existsSync(candidate + ".ts")) candidate += ".ts";
    if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
  }
  return nextResolve(specifier, context);
} });
const { getDb } = await import("../src/db/schema.ts");
const { createPlan, getPlan, updateConfig } = await import("../src/db/queries.ts");
const { agentTools, selection, registry } = await import("../src/lib/tools/registry.ts");
const { adapt } = await import("../src/lib/tools/executor.ts");
const { insertItem, ragDb } = await import("../src/lib/rag/store.ts");
const api = await import("../src/app/api/tools/route.ts");
after(() => { getDb().close(); rmSync(testData, {recursive:true,force:true}); });
const sample = {title:"测试",goal_description:"学习",duration_weeks:1,daily_hours:1,skill_level:"beginner"};
const plan = createPlan({...sample,tool_names:["get_progress"]});
const other = createPlan({...sample,tool_names:[]});
const request = data => new Request("http://localhost/api/tools",{method:"POST",body:JSON.stringify(data)});

test("plan selection persists and denies unavailable tools",async()=>{
  assert.deepEqual(getPlan(plan).tool_names,["get_progress"]);
  assert.deepEqual(getPlan(other).tool_names,[]);
  assert.deepEqual(agentTools("test","",[],other,[]),[]);
  assert.throws(()=>selection(["read_file"],false));
  assert.throws(()=>selection(["read_reports"],true));
  assert.equal((await api.PUT(request({plan:other,names:["read_file"]}))).status,400);
  assert.deepEqual(agentTools("test","",[],plan,["read_file","get_progress"]).map(tool=>tool.name),["get_progress"]);
});

test("custom topic, plan isolation, SQLite retrieval and audit redaction",async()=>{
  const tool={name:"redis_notes",label:"测试笔记",topic:"Redis",scope:"plan",attempts:2,timeout_s:5};
  assert.equal((await api.POST(request(tool))).status,201);
  assert.equal((await api.POST(request(tool))).status,409);
  assert.equal((await api.POST(request({...tool,name:"x_tool",handler:"fake"}))).status,400);
  assert.equal((await api.PUT(request({plan:other,names:[tool.name]}))).status,200);
  ragDb();
  for (const [id,title] of [[plan,"Redis other"],[other,"Redis target"],[other,"MySQL"]]) {
    insertItem({plan:id,kind:"card",title,body:"unique_query",source:"sample",stage:"test"},title);
  }
  const [search] = agentTools("custom","",[],other,getPlan(other).tool_names);
  const result = await search.execute("lookup",{query:"unique_query"});
  assert.match(result.content[0].text,/Redis target/);
  assert.doesNotMatch(result.content[0].text,/Redis other|MySQL/);
  await assert.rejects(search.execute("invalid",{query:"q",plan}),/INVALID_ARGUMENTS/);
  const catalog = await api.GET().json();
  assert.equal(catalog.tools.find(item=>item.name===tool.name).handler,undefined);
  assert.doesNotMatch(JSON.stringify(catalog.logs),/unique_query/);
  assert.deepEqual(getPlan(plan).tool_names,["get_progress"]);
});

test("executor enforces grants, dependency, risk, retry, output and timeout", async()=>{
  const base=registry().get("get_progress");
  const context={names:[base.name],runId:"policy",agent:"teacher",permissions:new Set(["learning.read"]),healthy:()=>true};
  const run=(changes={},override={})=>adapt({...base,...changes},{...context,...override}).execute("call",{});
  await assert.rejects(run({},{names:[]}),/PERMISSION_DENIED/);
  await assert.rejects(run({},{healthy:()=>false}),/DEPENDENCY_UNAVAILABLE/);
  await assert.rejects(run({risk:"high"}),/APPROVAL_REQUIRED/);
  await assert.rejects(run({handler:async()=>({})}),/INVALID_OUTPUT/);
  await assert.rejects(run({timeout_s:0.005,handler:()=>new Promise(resolve=>setTimeout(resolve,50))}),/TOOL_TIMEOUT/);
  let calls=0;
  await run({retry:{attempts:2,delay_ms:1},handler:async()=>{
    if (++calls===1) throw Object.assign(Error(),{code:"SQLITE_BUSY"});
    return {content:[{type:"text",text:"ok"}],details:{}};
  }});
  assert.equal(calls,2);
});

test("rootless Pi Agent receives only the selected tool and executes it",async t=>{
  const {runLocalAgent} = await import("../src/lib/pi-agent.ts");
  updateConfig({llm_provider:"openai",llm_model:"test",llm_api_key:"fake",llm_base_url:"https://example.invalid/v1",pi_compaction_enabled:false});
  let calls=0;
  t.mock.method(globalThis,"fetch",async(_,init)=>{
    const body=JSON.parse(init.body);
    calls++;
    assert.deepEqual(body.tools.map(tool=>tool.function.name),["get_progress"]);
    const delta=calls===1?{role:"assistant",tool_calls:[{index:0,id:"progress",type:"function",function:{name:"get_progress",arguments:"{}"}}]}:{role:"assistant",content:"done"};
    const finish=calls===1?"tool_calls":"stop";
    const chunks=[delta,{}].map((part,index)=>({id:"fake",model:"test",object:"chat.completion.chunk",created:1,choices:[{index:0,delta:part,finish_reason:index?finish:null}]}));
    return new Response(chunks.map(chunk=>"data: "+JSON.stringify(chunk)+"\n\n").join("")+"data: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
  });
  const result=await runLocalAgent({planId:plan,selected:getPlan(plan).tool_names,prompt:"进度",systemPrompt:"test"});
  assert.equal(result.text,"done");
  assert.equal(calls,2);
  assert.equal(getDb().prepare("SELECT status FROM tool_execution_log WHERE agent='teacher' AND plan_id=? AND name='get_progress'").get(plan).status,"OK");
});

test("filesystem tools read a scoped file and reject escape",async()=>{
  const {writeFileSync}=await import("node:fs");
  writeFileSync(path.join(testData,"note.txt"),"sample marker");
  const files=[];
  const tools=agentTools("files",testData,files,plan,["grep","read_file"]);
  assert.equal(tools.length,2);
  const read=tools.find(tool=>tool.name==="read_file");
  assert.match((await read.execute("ok",{path:"note.txt"})).content[0].text,/sample marker/);
  await assert.rejects(read.execute("bad",{path:"../note.txt"}));
  assert.deepEqual(files,["note.txt"]);
  const grep=tools.find(tool=>tool.name==="grep");
  assert.match((await grep.execute("find",{pattern:"marker",path:"note.txt"})).content[0].text,/note.txt/);
});
