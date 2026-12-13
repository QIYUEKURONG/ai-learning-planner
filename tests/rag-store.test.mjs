import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";

const testData = mkdtempSync(path.join(tmpdir(), "rag-test-"));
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
for (const key of Object.keys(process.env)) if (key.startsWith("RAG_")) delete process.env[key];
const { createPlan, deletePlan } = await import("../src/db/queries.ts");
const { ragDb, search, insertItem, settings } = await import("../src/lib/rag/store.ts");
const { configure } = await import("../src/lib/rag/import.ts");
const db = ragDb();
after(() => {
  db.close();
  rmSync(testData, { recursive: true, force: true });
});
test("source opt-in, incremental indexing, isolation and retained cards", async () => {
  const plan = createPlan({ title: "test", goal_description: "test", duration_weeks: 1, daily_hours: 1,
    skill_level: "beginner", source_type: "code", source_path: testData });
  writeFileSync(path.join(testData, "demo.ts"), "function getUserById(){ return 42; }");
  assert.equal(settings(plan), undefined);
  await configure(plan, true)();
  const rows = await search("getUserById", "material", plan);
  assert.equal(rows.length, 1, settings(plan).status);
  assert.equal((await search("getUserById", "material", "other")).length, 0);
  await configure(plan, true)();
  assert.equal((await search("getUserById", "material", plan))[0].id, rows[0].id);
  await configure(plan, false)();
  assert.deepEqual(await search("getUserById", "material", plan), []);
  insertItem({ kind: "card", plan, stage: "a", title: "循环依赖", body: "三级缓存", source: "test" }, "abc");
  assert.equal((await search("循环依赖", "card", plan, "b")).length, 0);
  deletePlan(plan);
  assert.equal((await search("循环依赖", "card")).length, 1);
  assert.equal(db.prepare("SELECT count(*) AS total FROM rag_words").get().total, 1);
});

test("hybrid service contract and optional reranking", async context => {
  process.env.RAG_MILVUS_URL = "http://milvus.invalid";
  process.env.RAG_EMBEDDING_URL = "http://embed.invalid";
  process.env.RAG_EMBEDDING_MODEL = "sample";
  process.env.RAG_RERANK_URL = "http://rerank.invalid";
  process.env.RAG_RERANK_MODEL = "sample";
  const vector = await import("../src/lib/rag/vector.ts?mock");
  const row = db.prepare("SELECT id, plan FROM rag_item LIMIT 1").get();
  const calls = [];
  let exists = false;
  let rankFailure = false;
  context.mock.method(globalThis, "fetch", async (url, options) => {
    const params = JSON.parse(options.body);
    calls.push(url);
    if (url.includes("rerank")) {
      if (rankFailure) return new Response(null, { status: 503 });
      return Response.json({ results: params.documents.length === 1 ? [{index: 0, score: 0.2}] :
        [{ index: 1, relevance_score: 0.875 }, { index: 0 }] });
    }
    if (url.includes("embed")) return Response.json({ data: [{ index: 0, embedding: [1, 0] }] });
    assert.match(params.collectionName, /^personal_knowledge_[a-f0-9]{20}$/);
    if (url.endsWith("search")) return Response.json({ data: [{ id: row.id, distance: 0.3 }, { id: 123, distance: 0.29 }] });
    if (url.endsWith("upsert")) assert.equal(params.data[0].id, row.id);
    return Response.json({ code: 0, data: { has: exists } });
  });
  await vector.syncVectors("card", row.plan);
  assert.ok(calls.some(url => url.endsWith("upsert")));
  assert.deepEqual(await vector.vectorSearch("缓存", "card"), [String(row.id)]);
  assert.equal((await vector.diagnoseVectors()).passed, false);
  exists = true;
  const health = await vector.diagnoseVectors();
  assert.equal(health.passed, true);
  assert.equal(health.synced, 1);
  const events = [];
  const results = await search("循环依赖", "card", undefined, undefined, false, [], entry => events.push(entry));
  assert.equal(results.length, 1);
  assert.match(events[0].rows[0], /#\d+ · -/);
  assert.deepEqual(events[1].payload, { model: "sample", input: ["循环依赖"] });
  assert.deepEqual(events[2].vector, [1, 0]);
  assert.match(events[3].detail, /personal_knowledge_/);
  assert.match(events[4].rows[1], /低于阈值/);
  assert.match(events[5].rows[0], /0.03278688/);
  assert.equal(events[7].state, "跳过");
  assert.ok(events.every(entry => entry.ms >= 0));
  insertItem({ kind: "card", plan: row.plan, stage: "a", title: "循环依赖补充", body: "补充说明", source: "test" }, "second");
  const ranked = [];
  await search("循环依赖", "card", undefined, undefined, false, [], entry => ranked.push(entry));
  const rankStep = ranked.find(entry => entry.title.startsWith("Rerank"));
  assert.match(rankStep.rows[0], /0\.875 · 保留$/);
  assert.match(rankStep.rows[1], /未返回分数/);
  assert.equal(events[0].channel, "bm25");
  assert.equal(events[2].channel, "vector");
  assert.equal(events[5].channel, "fusion");
  const setCutoff = minScore => db.prepare("INSERT OR REPLACE INTO rag_connection VALUES(2,?)").run(JSON.stringify({
    enabled:true, url:"https://rerank.invalid", model:"sample", key:"", minScore,
  }));
  setCutoff(0.875);
  assert.equal((await search("循环依赖","card")).length,1);
  setCutoff(0.9);
  assert.deepEqual(await search("循环依赖","card"),[]);
  assert.deepEqual(await search("无匹配关键词","card"),[]);
  rankFailure = true;
  await assert.rejects(search("循环依赖", "card"), /精排过滤失败/);
  rankFailure = false;
  db.prepare("DELETE FROM rag_connection WHERE id=2").run();
  assert.deepEqual(await vector.rerank("缓存", ["A", "B"]), [1, 0]);
  const { currentRank, validateRank } = await import("../src/lib/rag/config.ts");
  const off = validateRank({ enabled: false });
  db.prepare("INSERT OR REPLACE INTO rag_connection VALUES(2,?)").run(JSON.stringify(off));
  const before = calls.length;
  assert.equal(await vector.rerank("缓存", ["A", "B"]), null);
  assert.equal(calls.length, before);
  const on = validateRank({ ...off, enabled: true, key: "demo", url: "https://rerank.invalid/v1/rerank" });
  db.prepare("INSERT OR REPLACE INTO rag_connection VALUES(2,?)").run(JSON.stringify(on));
  assert.equal(currentRank().enabled, true);
  assert.equal(validateRank({ ...on, key: "", url: "https://other.invalid" }).key, "");
  assert.deepEqual(await vector.rerank("缓存", ["A", "B"]), [1, 0]);
  process.env.RAG_EMBEDDING_MODEL = "other";
  assert.deepEqual(await vector.vectorSearch("缓存", "card"), []);
});

test("changing similarity cutoff does not invalidate the same model index", async () => {
  const { validated, versionOf } = await import("../src/lib/rag/config.ts");
  const input = { enabled:true, endpoint:"http://127.0.0.1:19530", embedding:"http://127.0.0.1:11434/v1/embeddings", model:"local", key:"", token:"" };
  assert.throws(() => validated({ ...input, minSimilarity: 1.01 }));
  assert.throws(() => validated({ ...input, minSimilarity: -1.1 }));
  assert.throws(() => validated({ ...input, bm25K: 0 }));
  assert.throws(() => validated({ ...input, vectorK: 2.5 }));
  assert.throws(() => validated({ ...input, fusionK: 3, finalK: 4 }));
  assert.equal(validated({ ...input, finalK: 1 }).finalK, 1);
  assert.equal(versionOf(validated({ ...input, minSimilarity: 0 })), versionOf(validated({ ...input, minSimilarity: 0.9 })));
});
