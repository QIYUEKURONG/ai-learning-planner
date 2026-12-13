import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import { calculateCost, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { Agent, convertToLlm, estimateContextTokens } from "@earendil-works/pi-agent-core";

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
const { createPiCompactor } = await import("../src/lib/pi-compaction.ts");
const { parsePiProfiles, findPiProfile, hasKnownPiPrice } = await import("../src/lib/pi-settings.ts");
const { recordPiUsage, getPiUsageReport } = await import("../src/lib/pi-usage.ts");
const { getConfig, updateConfig } = await import("../src/db/queries.ts");
const { getDb } = await import("../src/db/schema.ts");
after(() => { getDb().close(); rmSync(testData, { recursive: true, force: true }); });

const model = { id: "test", name: "test", api: "openai-completions", provider: "openai",
  baseUrl: "https://example.invalid/v1", reasoning: false, input: ["text"], contextWindow: 4096, maxTokens: 512,
  cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 2 } };
const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
const assistant = (text, usage = emptyUsage()) => ({ role: "assistant", content: [{ type: "text", text }],
  api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: 1, usage });
const user = (content) => ({ role: "user", content, timestamp: 1 });
const history = () => [user("old question " + "x".repeat(18000)), assistant("old answer"), user("latest question")];
function compactor(enabled = true, response = assistant("## Goal\nStudy the code. Keep learning.")) {
  const calls = [], summaries = [], traces = [];
  return { calls, summaries, traces, prepare: createPiCompactor({ enabled, model, apiKey: "fake",
    streamFn: async (_model, context, options) => {
      calls.push({ context, options });
      return { result: async () => response };
    }, onSummary: (message) => summaries.push(message), onTrace: (text) => traces.push(text),
  }) };
}

test("disabled switch makes no summary request even during forced recovery", async () => {
  const c = compactor(false), input = history();
  assert.equal(await c.prepare(input, undefined, true), input);
  assert.equal(c.calls.length, 0);
});

test("below threshold leaves context intact", async () => {
  const c = compactor(), input = [user("hello"), assistant("hi"), user("continue")];
  assert.equal(await c.prepare(input), input);
  assert.equal(c.calls.length, 0);
});

test("native compaction preserves system and latest input, shrinks context, and records each request", async () => {
  const c = compactor(), system = { role: "system", content: "system rules", timestamp: 1 };
  const input = [system, ...history()];
  const next = await c.prepare(input);
  assert.equal(next[0], system);
  assert.equal(next.at(-1).content, "latest question");
  assert.ok(next.some((m) => m.role === "compactionSummary"));
  assert.ok(estimateContextTokens(next).tokens < estimateContextTokens(input).tokens);
  assert.equal(c.calls.length, c.summaries.length);
  assert.ok(c.calls.length > 0);
  assert.equal(c.calls[0].options.cacheRetention, "none");
  assert.equal(c.calls[0].options.apiKey, "fake");
  assert.equal(c.calls[0].options.maxRetries, 0);
  assert.equal(await c.prepare(input).then((m) => m.at(-1).content), "latest question");
  assert.equal(c.summaries.length, 1);
  assert.equal(input.length, 4);
});

test("old provider usage is cleared only in the rebuilt projection", async () => {
  const c = compactor();
  const oldUsage = { ...emptyUsage(), input: 10000, totalTokens: 10000 };
  const input = [...history(), assistant("recent answer", oldUsage), user("next")];
  const result = await c.prepare(input);
  assert.ok(result.some((m) => m.role === "compactionSummary"));
  assert.equal(input[3].usage.input, 10000);
  assert.ok(estimateContextTokens(result).tokens < 4096);
});

test("failure keeps context; failed request is still reported; force propagates failure", async () => {
  const c = compactor(true, { ...assistant(""), stopReason: "error", errorMessage: "test failure" });
  const input = history();
  assert.equal(await c.prepare(input), input);
  assert.equal(c.summaries.length, 1);
  assert.equal(await c.prepare(input), input);
  assert.equal(c.calls.length, 1);
  await assert.rejects(c.prepare(input, undefined, true), /test failure/);
});

test("split-turn compaction preserves call/result pairs and latest tool result", async () => {
  const c = compactor();
  const call = { ...assistant(""), content: [{ type: "toolCall", id: "call1", name: "read_file", arguments: { path: "a.ts" } }], stopReason: "toolUse" };
  const result = { role: "toolResult", toolCallId: "call1", toolName: "read_file", content: [{ type: "text", text: "small result" }], isError: false, timestamp: 1 };
  const input = [...history().slice(0, 2), user("inspect"), call, result];
  const next = await c.prepare(input);
  const llm = convertToLlm(next);
  for (const message of llm.filter((m) => m.role === "toolResult")) {
    assert.ok(llm.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.id === message.toolCallId)));
  }
  assert.equal(next.at(-1), result);
  assert.equal(c.summaries.length, 2);
});

test("real Agent loop invokes compression after tools, before next provider request", async () => {
  const c = compactor(), requests = [];
  const streamFn = async (_model, context) => {
    requests.push(context);
    const stream = createAssistantMessageEventStream();
    const response = requests.length === 1
      ? { ...assistant(""), content: [{ type: "toolCall", id: "read", name: "read_file", arguments: {} }], stopReason: "toolUse" }
      : assistant("finished");
    stream.push({ type: "done", reason: response.stopReason, message: response });
    return stream;
  };
  const agent = new Agent({ streamFn, convertToLlm,
    prepareRequest: async ({ context }, signal) => ({ context: { ...context, messages: await c.prepare(context.messages, signal) } }),
    initialState: { model, systemPrompt: "test", tools: [{ name: "read_file", label: "read", description: "read",
      parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "x".repeat(22000) }], details: {} }) }] },
  });
  await agent.prompt("read and explain");
  assert.equal(requests.length, 2);
  assert.ok(c.calls.length > 0);
  assert.ok(requests[1].messages.some((m) => m.role === "user" && JSON.stringify(m.content).includes("Study the code")), JSON.stringify({ traces: c.traces, messages: requests[1].messages.map((m) => ({ role: m.role, content: JSON.stringify(m.content).slice(0, 180) })) }));
});

test("model profiles validate prices and isolate endpoints; migrations and usage persist", () => {
  const profile = { provider: "openai", model: "test", baseUrl: "https://example.invalid/v1/", contextWindow: 4096, maxTokens: 512,
    input: 1, output: 4, cacheRead: 0.1, cacheWrite: 2 };
  const profiles = parsePiProfiles([profile]);
  assert.equal(findPiProfile(profiles, "openai", "test", "https://example.invalid/v1"), profiles[0]);
  assert.equal(findPiProfile(profiles, "openai", "test", "https://other.invalid"), undefined);
  assert.throws(() => parsePiProfiles([{ ...profile, input: -1 }]));
  assert.throws(() => parsePiProfiles([{ ...profile, input: NaN }]));
  assert.throws(() => parsePiProfiles([{ ...profile, maxTokens: 4096 }]));
  updateConfig({ pi_compaction_enabled: true, pi_model_profiles: profiles });
  assert.equal(getConfig().pi_compaction_enabled, true);
  assert.deepEqual(getConfig().pi_model_profiles, profiles);
  const usage = { ...emptyUsage(), input: 1000000, output: 500000, cacheRead: 200000, cacheWrite: 100000, totalTokens: 1800000 };
  const expected = calculateCost(model, structuredClone(usage)).total;
  assert.equal(recordPiUsage({ runId: "test", purpose: "compaction", model, usage, profile }), expected);
  assert.equal(expected, 3.22);
  assert.equal(recordPiUsage({ runId: "test", purpose: "compaction", model, usage }), null);
  assert.equal(hasKnownPiPrice({ ...profile, cacheRead: null }, usage), false);
  assert.equal(hasKnownPiPrice({ ...profile, cacheRead: null }, { ...usage, cacheRead: 0 }), true);
  const report = getPiUsageReport();
  assert.equal(report.totals[0].calls, 2);
  assert.equal(report.totals[0].unknown_calls, 1);
  assert.equal(report.totals[0].known_usd, expected);
});

test("local Agent recovers overflow once through the actual provider adapter; disabled switch never summarizes", async (t) => {
  const { runLocalAgent } = await import("../src/lib/pi-agent.ts");
  const profile = { provider: "openai", model: "test", baseUrl: model.baseUrl, contextWindow: 4096,
    maxTokens: 512, input: 1, output: 4, cacheRead: 0.1, cacheWrite: 2 };
  updateConfig({ llm_provider: "openai", llm_model: "test", llm_api_key: "fake", llm_base_url: model.baseUrl,
    pi_model_profiles: [profile], pi_compaction_enabled: true });
  let requests = 0, retryFails = false;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    requests++;
    const body = JSON.parse(init.body);
    assert.equal(body.model, "test");
    if (requests === 1 || (retryFails && requests === 3)) {
      return Response.json({ error: { message: "maximum context length is 4096 tokens", type: "invalid_request_error", code: "context_length_exceeded" } }, { status: 400 });
    }
    const text = requests === 2 ? "## Goal\nContinue the lesson." : "Recovered answer";
    const data = [
      { id: "fake", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
      { id: "fake", object: "chat.completion.chunk", created: 1, model: "test", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } },
    ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
    return new Response(data, { headers: { "Content-Type": "text/event-stream" } });
  });
  const params = { root: testData, systemPrompt: "teach", prompt: "continue", maxToolCalls: 2,
    history: [{ role: "user", content: "old question ".repeat(80) }, { role: "assistant", content: "old answer ".repeat(80) }] };
  assert.equal((await runLocalAgent(params)).text, "Recovered answer");
  assert.equal(requests, 3);
  requests = 0;
  retryFails = true;
  await assert.rejects(runLocalAgent(params), /context length/);
  assert.equal(requests, 3);
  requests = 0;
  updateConfig({ pi_compaction_enabled: false });
  await assert.rejects(runLocalAgent(params), /context length/);
  assert.equal(requests, 1);
});
