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
const { runSupervisorReview, supervisorDirectory, commentFromSupervisorJson } = await import("../src/lib/supervisor.ts");
const { DEFAULT_SUPERVISOR_OBSERVERS, parseSupervisorObservers, parseObserverReport } = await import("../src/lib/supervisor-settings.ts");
const { getConfig, updateConfig } = await import("../src/db/queries.ts");
const { getDb } = await import("../src/db/schema.ts");
after(() => { getDb().close(); rmSync(testData, { recursive: true, force: true }); });
const connection = { llm_provider: "openai", llm_model: "test", llm_base_url: "", llm_api_key: "fake" };
const params = { stageId: "stage-test", stage: { title: "事务", key_topics: ["幂等"], learning_objectives: ["理解重试"] },
  studentMessage: "有事务就不会重复扣款吗？", tutorReply: "有事务就不会重复扣款。" };
const issue = { verdict: "issues", summary: "事务不能代替幂等", findings: [{ quote: params.tutorReply, issue: "事务不能保证跨请求去重", evidence: "未验证源码，需核对幂等键约束", suggestion: "区分事务原子性与请求幂等" }] };

test("observer settings validate and persist without model credentials", () => {
  assert.equal(getConfig().supervisor_observers.length, 3);
  const observers = parseSupervisorObservers(DEFAULT_SUPERVISOR_OBSERVERS);
  updateConfig({ supervisor_observers: observers });
  assert.deepEqual(getConfig().supervisor_observers, observers);
  assert.throws(() => parseSupervisorObservers(observers.map((o) => ({ ...o, enabled: false }))));
  assert.throws(() => parseSupervisorObservers([{ ...observers[0], id: "../../escape" }]));
  assert.throws(() => parseSupervisorObservers([{ ...observers[0], maxToolCalls: 99 }]));
  assert.throws(() => supervisorDirectory("../bad", "test"));
});

test("invalid reports never become a pass", () => {
  assert.throws(() => parseObserverReport({ summary: "looks fine", findings: [] }));
  assert.throws(() => parseObserverReport({ verdict: "issues", summary: "wrong", findings: [] }));
  assert.throws(() => commentFromSupervisorJson('{"comment":"looks fine"}'));
  assert.throws(() => commentFromSupervisorJson('{"ok":false}'));
  assert.equal(commentFromSupervisorJson('{"ok":true}'), null);
});

async function submit(request, data) {
  assert.equal(request.writer.name, "write_file");
  await request.writer.execute("submit", data, request.signal);
  return "已提交";
}

test("independent observers write numbered files; real read tool supplies files to main; tutor stays untouched", async () => {
  let active = 0, maximum = 0, mainRead = false;
  const original = structuredClone(params);
  const result = await runSupervisorReview(params, { observers: DEFAULT_SUPERVISOR_OBSERVERS, connection,
    run: async (request) => {
      if (request.tools) {
        const content = await request.tools[0].execute("read", {});
        assert.match(content.content[0].text, /事务不能代替幂等/);
        assert.match(content.content[0].text, /01-credibility.md/);
        assert.match(content.content[0].text, /03-clarity.md/);
        mainRead = true;
        return submit(request, { conclusion: "需要纠正：事务不能保证请求幂等。建议核对幂等键约束。" });
      }
      active++; maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return submit(request, issue);
    } });
  assert.equal(mainRead, true);
  assert.equal(maximum, 2);
  assert.match(result, /需要纠正/);
  assert.deepEqual(params, original);
  const runs = readdirSync(path.join(testData, "supervisor", params.stageId));
  const dir = supervisorDirectory(params.stageId, runs.at(-1));
  assert.deepEqual(readdirSync(dir).sort(), ["00-task.json", "01-credibility.md", "02-optimization.md", "03-clarity.md", "90-conclusion.md"]);
  assert.ok(!readFileSync(path.join(dir, "00-task.json"), "utf8").includes("fake"));
});

test("partial failures remain visible; all failures skip main and never pass", async () => {
  let mainCalls = 0;
  const run = async (request) => {
    if (request.tools) { mainCalls++; await request.tools[0].execute("read", {}); return submit(request, { conclusion: "有部分检查失败，不能认定整体通过。" }); }
    if (request.systemPrompt.includes("可信度")) throw new Error("timeout");
    return submit(request, { verdict: "uncertain", summary: "没有原始依据", findings: [] });
  };
  const partial = await runSupervisorReview(params, { observers: DEFAULT_SUPERVISOR_OBSERVERS, connection, run });
  assert.match(partial, /可信度与可行性：审查失败/);
  assert.match(partial, /解法优化：证据不足/);
  assert.equal(mainCalls, 1);
  const all = await runSupervisorReview(params, { observers: DEFAULT_SUPERVISOR_OBSERVERS, connection,
    run: async () => { throw new Error("all failed"); } });
  assert.match(all, /全部观察 Agent 审查失败/);
});

test("main cannot claim completion without reading reports", async () => {
  const result = await runSupervisorReview(params, { observers: DEFAULT_SUPERVISOR_OBSERVERS, connection,
    run: async (request) => request.tools ? "all passed" : submit(request, issue) });
  assert.match(result, /未读取报告/);
  assert.ok(!result.includes("all passed"));
});

test("cancelled review saves failed statuses without calling models", async () => {
  const controller = new AbortController(); controller.abort();
  let calls = 0;
  const result = await runSupervisorReview({ ...params, signal: controller.signal }, {
    observers: DEFAULT_SUPERVISOR_OBSERVERS, connection, run: async () => { calls++; return ""; } });
  assert.equal(calls, 0);
  assert.match(result, /取消|超时/);
});

test("actual Pi main Agent calls read_reports and every observer/main request is metered", async (t) => {
  const { runIsolatedSubagent } = await import("../src/lib/pi-agent.ts");
  const { getPiUsageReport } = await import("../src/lib/pi-usage.ts");
  let requests = 0, reads = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    requests++;
    const body = JSON.parse(init.body);
    assert.deepEqual(body.thinking, {type:"disabled"});
    const isMain = body.tools?.some((tool) => tool.function?.name === "read_reports");
    let delta, finish;
    if (body.tools?.some(tool => tool.function.name === "list_dir") && !body.messages.some(message => message.role === "tool")) {
      delta = {role:"assistant",tool_calls:[{index:0,id:"list",type:"function",function:{name:"list_dir",arguments:"{}"}}]};
      finish = "tool_calls";
    } else if (isMain && !body.messages.some((message) => message.role === "tool")) {
      reads++;
      delta = { role: "assistant", tool_calls: [{ index: 0, id: "reports", type: "function", function: { name: "read_reports", arguments: "{}" } }] };
      finish = "tool_calls";
    } else {
      assert.ok(body.tools.some(tool => tool.function.name === "write_file"));
      const data = isMain ? { conclusion: "需要纠正：事务不能代替幂等。" } : issue;
      delta = { role: "assistant", tool_calls: [{ index: 0, id: "save", type: "function",
        function: { name: "write_file", arguments: JSON.stringify(data) } }] };
      finish = "tool_calls";
    }
    const chunks = [
      { id: "fake", model: "test", object: "chat.completion.chunk", created: 1, choices: [{ index: 0, delta, finish_reason: null }] },
      { id: "fake", model: "test", object: "chat.completion.chunk", created: 1, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } },
    ];
    return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  });
  const log = [];
  const result = await runSupervisorReview({ ...params, stageId: "real-pi", sourceRoot:testData, selected:["list_dir"], onTool: event => log.push(event) }, {
    observers: DEFAULT_SUPERVISOR_OBSERVERS, connection: { ...connection, llm_provider:"deepseek", llm_model:"deepseek-v4-flash", llm_base_url: "https://example.invalid/v1" }, run: runIsolatedSubagent,
  });
  assert.match(result, /需要纠正/);
  const runId = readdirSync(path.join(testData, "supervisor", "real-pi"))[0];
  const rows = getDb().prepare("SELECT agent, status, arguments_json FROM tool_execution_log WHERE run_id=? AND name='write_file' ORDER BY id").all(runId);
  assert.deepEqual(rows.map(row => row.agent).sort(), ["dispatcher","observer:clarity","observer:credibility","observer:optimization","supervisor"]);
  assert.ok(rows.every(row => row.status === "OK" && row.arguments_json === "{}"));
  assert.equal(readFileSync(path.join(supervisorDirectory("real-pi",runId),"90-conclusion.md"),"utf8"), result);
  assert.equal(log.length, 8);
  assert.deepEqual(log.filter(entry=>entry.tool==="list_dir").map(entry=>entry.agent).sort(),
    ["observer:credibility","observer:optimization"]);
  assert.ok(log.every(entry => entry.runId === runId && entry.status === "OK" && entry.durationMs >= 0));
  assert.equal(log[0].label,"调度器");
  assert.equal(log.find(entry => entry.file === "01-credibility.md").label,"观察 1 · 可信度与可行性");
  assert.deepEqual(log.slice(-2).map(entry => [entry.label,entry.tool]),[["主监督官","read_reports"],["主监督官","write_file"]]);
  assert.doesNotMatch(JSON.stringify(log),/事务|重复扣款/);
  const { addChatMessage, getChatHistory } = await import("../src/db/queries.ts");
  addChatMessage("real-pi","supervisor",result,log);
  assert.deepEqual(getChatHistory("real-pi").at(-1).supervisor_log,log);
  assert.equal(requests, 7);
  assert.equal(reads, 1);
  const totals = getPiUsageReport().totals;
  assert.equal(totals.find((row) => row.purpose === "observer").calls, 5);
  assert.equal(totals.find((row) => row.purpose === "supervisor").calls, 2);
});

test("stream shows tutor before supervisor finishes and does not duplicate final result", async () => {
  const { streamNdjson, readNdjsonResponse } = await import("../src/lib/agent-stream.ts");
  let release, observed;
  const gate = new Promise((resolve) => { release = resolve; });
  const shown = new Promise((resolve) => { observed = resolve; });
  const response = streamNdjson(async (send) => {
    send({ type: "tutor", content: "导师原回复" });
    await gate;
    send({ type: "supervisor-tool", entry: {tool:"write_file"} });
    send({ type: "done", content: "导师原回复", supervisor: "纠正建议" });
  });
  const events = [];
  const result = readNdjsonResponse(response, () => {}, (event) => { events.push(event); observed(); });
  await shown;
  assert.deepEqual(events, [{ type: "tutor", content: "导师原回复" }]);
  release();
  const final = await result;
  assert.equal(final.supervisor, "纠正建议");
  assert.deepEqual(events[1], {type:"supervisor-tool",entry:{tool:"write_file"}});
  assert.equal(events.length, 2);
});

test("write_file blocks path injection, duplicate submissions and premature conclusions", async () => {
  const log = [];
  const result = await runSupervisorReview({...params,stageId:"scope",onTool: entry => log.push(entry)}, {
    observers: DEFAULT_SUPERVISOR_OBSERVERS.slice(0,1), connection,
    run: async request => {
      if (!request.tools) {
        await assert.rejects(submit(request, {...issue, path:"../escape.md"}), /INVALID_ARGUMENTS/);
        await submit(request, issue);
        await assert.rejects(submit(request, issue), /EXECUTION_FAILED/);
        return "ok";
      }
      await assert.rejects(submit(request, {conclusion:"跳过读取"}), /EXECUTION_FAILED/);
      await request.tools[0].execute("read", {});
      return submit(request, {conclusion:"完成读取"});
    },
  });
  assert.match(result,/完成读取/);
  assert.ok(log.some(entry=>entry.agent==="supervisor" && entry.status==="EXECUTION_FAILED" && entry.file==="90-conclusion.md"));
  assert.equal(existsSync(path.join(testData,"supervisor","scope","escape.md")),false);
});

test("plain responses cannot claim an observation or conclusion was saved", async () => {
  const options = { observers:DEFAULT_SUPERVISOR_OBSERVERS.slice(0,1), connection };
  const skipped = await runSupervisorReview(params, {...options, run:async()=>JSON.stringify(issue)});
  assert.match(skipped,/全部观察 Agent 审查失败/);
  const noConclusion = await runSupervisorReview(params, {...options, run:async request=>{
    if (!request.tools) return submit(request, issue);
    await request.tools[0].execute("read", {});
    return "我已经保存";
  }});
  assert.match(noConclusion,/未成功调用 write_file/);
  assert.doesNotMatch(noConclusion,/我已经保存/);
});

test("DeepSeek reasoning exhaustion is reported as truncation and never as a successful submission", async t => {
  const {runIsolatedSubagent} = await import("../src/lib/pi-agent.ts");
  const log = [];
  t.mock.method(globalThis, "fetch", async (_,init) => {
    const body = JSON.parse(init.body);
    assert.deepEqual(body.thinking, {type:"disabled"});
    const chunk = { id:"truncated", model:body.model, object:"chat.completion.chunk", created:1,
      choices:[{index:0,delta:{role:"assistant",reasoning_content:"private-test"},finish_reason:"length"}],
      usage:{prompt_tokens:4969,completion_tokens:2048,completion_tokens_details:{reasoning_tokens:2048}} };
    return new Response("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
  });
  const result = await runSupervisorReview({...params,stageId:"cutoff",onTool:entry=>log.push(entry)}, {
    observers:DEFAULT_SUPERVISOR_OBSERVERS,run:runIsolatedSubagent,
    connection:{...connection,llm_provider:"deepseek",llm_model:"deepseek-v4-flash",llm_base_url:"https://example.invalid/v1"}
  });
  assert.match(result,/输出达到上限（2048 Token，其中推理 2048）/);
  assert.doesNotMatch(result,/private-test/);
  assert.equal(log.length,5);
  assert.ok(log.every(entry=>entry.agent==="dispatcher"));
});
