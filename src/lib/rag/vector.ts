import { step, safeReason, type Reporter } from "./request-log";
import { getDb } from "@/db/schema";

import { currentConfig, currentRank, versionOf, type VectorConfig } from "./config";

async function post(url: string, body: object, token?: string) {
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("检索服务 HTTP " + response.status);
  const result = await response.json();
  if (result.code) throw new Error("向量服务异常 " + result.code);
  return result.data;
}

function collection(config: VectorConfig, kind: string) {
  const name = kind === "card" ? "personal_knowledge" : "material_chunks";
  return name + "_" + versionOf(config);
}

function milvus(config: VectorConfig, path: string, kind: string, args: object = {}) {
  return post(config.endpoint + "/v2/vectordb/" + path, {
    collectionName: collection(config, kind), ...args,
  }, config.token);
}

async function embed(config: VectorConfig, input: string[], log?: Reporter) {
  const payload = { model: config.model, input };
  if (log) {
    const url = new URL(config.embedding);
    step(log, performance.now(), "Embedding · 请求", "POST " + url.origin + " · 请求体如下，鉴权信息已隐藏", "开始", undefined, { payload });
  }
  const data = await post(config.embedding, payload, config.key);
  return input.map((_, index) => {
    const vector = data.find((item: { index: number }) => item.index === index)?.embedding;
    if (!Array.isArray(vector) || !vector.length || !vector.every(Number.isFinite)) throw new Error("向量格式错误");
    return vector as number[];
  });
}

export async function probe(config: VectorConfig, service: string) {
  if (service === "embed") return "Embedding 可用 · " + (await embed(config, ["知识库连接测试"]))[0].length + " 维";
  const result = await milvus(config, "collections/has", "card");
  if (typeof result?.has !== "boolean") throw new Error("Milvus 响应格式错误");
  return "Milvus 可连接";
}

export async function diagnoseVectors() {
  const config = currentConfig();
  const version = versionOf(config);
  const count = getDb().prepare("SELECT count(*) total, count(CASE WHEN vector_version=? THEN 1 END) synced FROM rag_item WHERE kind='card'").get(version) as { total: number; synced: number };
  const info = { ...count, enabled: config.enabled, model: config.model, endpoint: config.endpoint,
    embedding: config.embedding, embedStatus: "未检测", milvusStatus: "未检测", recall: "未检测", passed: false };
  const failure = (error: unknown) => {
    if (error instanceof Error && error.name === "TimeoutError") return "连接超时";
    if (error instanceof Error && /^(检索服务 HTTP|向量服务异常|向量格式错误)/.test(error.message)) return error.message;
    return "连接失败或响应格式不符";
  };
  const [encoded, collection] = await Promise.allSettled([
    embed(config, ["知识库连接测试"]),
    milvus(config, "collections/has", "card"),
  ]);
  info.embedStatus = encoded.status === "fulfilled" ? "生成成功 · " + encoded.value[0].length + " 维" : failure(encoded.reason);
  const exists = collection.status === "fulfilled" && collection.value?.has === true;
  info.milvusStatus = collection.status === "rejected" ? failure(collection.reason) : exists ?
    "可连接 · 个人集合存在" : collection.value?.has === false ? "可连接 · 尚无个人集合" : "响应格式不符";
  if (!exists || encoded.status !== "fulfilled") info.recall = "未执行 · 请检查服务与索引";
  else if (!count.synced) info.recall = "未执行 · 无已同步卡片";
  else {
    try {
      const ids = await searchVectors({ ...config, minSimilarity: -1 }, encoded.value, "card");
      info.passed = ids.length > 0;
      info.recall = info.passed ? "成功 · 找回 " + ids.length + " 张本地卡片" : "未找回本地卡片 · 请核对索引";
    } catch (error) { info.recall = failure(error); }
  }
  return info;
}

export async function syncVectors(kind: string, plan: string) {
  const config = currentConfig();
  if (!config.enabled) return;
  const version = versionOf(config);
  const db = getDb();
  const pending = db.prepare("SELECT id,title,body FROM rag_item WHERE kind=? AND plan=? AND vector_version<>? LIMIT 12");
  let ready = false;
  const active = () => {
    const now = currentConfig();
    return now.enabled && versionOf(now) === version && (kind === "card" ||
      !!db.prepare("SELECT 1 FROM rag_setting WHERE plan=? AND enabled=1").get(plan));
  };
  for (;;) {
    if (!active()) return;
    const rows = pending.all(kind, plan, version) as { id: number; title: string; body: string }[];
    if (!rows.length) return;
    const vectors = await embed(config, rows.map(row => row.title + "\n" + row.body));
    if (!active()) return;
    if (!ready && !(await milvus(config, "collections/has", kind)).has) {
      await milvus(config, "collections/create", kind, {
        dimension: vectors[0].length, metricType: "COSINE", autoId: false,
      });
    }
    ready = true;
    const data = rows.map((row, index) => ({ id: row.id, vector: vectors[index], plan }));
    if (!active()) return;
    await milvus(config, "entities/upsert", kind, { data });
    for (const row of rows) db.prepare("UPDATE rag_item SET vector_version=? WHERE id=? AND body=?").run(version, row.id, row.body);
  }
}

export async function rerank(query: string, documents: string[], config = currentRank(),
  onScores?: (scores: { index: number; relevance_score?: number; score?: number }[]) => void,
  topK = currentConfig().finalK) {
  const { enabled, url, model: reranker, key } = config;
  if (!enabled || !url || !reranker || !documents.length || (documents.length === 1 && config.minScore == null)) return null;
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) },
    body: JSON.stringify({ model: reranker, query, documents, top_n: Math.min(topK, documents.length) }),
  });
  if (!response.ok) throw new Error("精排服务 HTTP " + response.status);
  const data = await response.json();
  if (!Array.isArray(data.results)) throw new Error("invalid ranking");
  const indices: number[] = data.results.map((row: { index: number }) => row.index);
  if (!indices.every(index => Number.isInteger(index) && index >= 0 && index < documents.length)) throw new Error("invalid ranking");
  onScores?.(data.results);
  return [...new Set(indices)].slice(0, topK);
}

export async function vectorSearch(query: string, kind: string, plan?: string, report?: (status: string) => void, log?: Reporter) {
  let start = performance.now();
  const config = currentConfig();
  const version = versionOf(config);
  if (!config.enabled) {
    report?.("向量关闭");
    step(log, start, "Embedding / Milvus", "向量检索已关闭", "跳过");
    return [];
  }
  if (!getDb().prepare("SELECT 1 FROM rag_item WHERE kind=? AND vector_version=? AND (? IS NULL OR plan=?) LIMIT 1")
    .get(kind, version, plan ?? null, plan ?? null)) {
    report?.("无已同步向量");
    step(log, start, "Embedding / Milvus", "当前范围没有已同步到此模型的向量", "跳过");
    return [];
  }
  start = performance.now();
  const data = await embed(config, [query], log).catch(error => {
    step(log, start, "Embedding", config.model + " · " + safeReason(error) + "，未调用 Milvus，保留 BM25", "回退");
    throw error;
  });
  step(log, start, "Embedding · 问题向量化", config.model + " · " + data[0].length + " 维", "完成",
    ["前 8 维：" + data[0].slice(0, 8).join(", ")], { vector: data[0] });
  start = performance.now();
  const ids = await searchVectors(config, data, kind, plan, log, report).catch(error => {
    step(log, start, "Milvus", safeReason(error) + "，保留 BM25", "回退");
    throw error;
  });
  return ids;
}

async function searchVectors(config: VectorConfig, data: number[][], kind: string, plan?: string, log?: Reporter,
  report?: (status: string) => void) {
  const start = performance.now();
  const hits = await milvus(config, "entities/search", kind, {
    data, limit: config.vectorK, ...(plan ? { filter: "plan == " + JSON.stringify(plan) } : {}),
  });
  const candidates = hits as { id: number; distance?: number }[];
  if (log) step(log, start, "Milvus · 余弦相似度", collection(config, kind) +
    " · Top " + config.vectorK + " · 返回 " + candidates.length + " 条，越大越相似", "完成",
    candidates.map(hit => "#" + hit.id + " · " + (hit.distance ?? "未返回分数")));
  const filterStart = performance.now();
  const valid = getDb().prepare("SELECT 1 FROM rag_item WHERE id=? AND vector_version=? AND kind=? AND (? IS NULL OR plan=?)");
  const version = versionOf(config);
  const ids: string[] = [];
  const reasons: string[] = [];
  for (const hit of candidates) {
    let reason = "";
    if (typeof hit.distance !== "number" || !Number.isFinite(hit.distance)) reason = "分数无效";
    else if (hit.distance < config.minSimilarity) reason = "低于阈值";
    else if (!valid.get(hit.id, version, kind, plan ?? null, plan ?? null)) reason = "本地记录、范围或版本不匹配";
    else ids.push(String(hit.id));
    if (log) reasons.push("#" + hit.id + " · " + (hit.distance ?? "—") + " · " + (reason ? "过滤：" + reason : "保留"));
  }
  step(log, filterStart, "向量过滤", "COSINE ≥ " + config.minSimilarity + " · 保留 " + ids.length +
    " / " + candidates.length + "，不影响 BM25 候选", "完成", reasons);
  report?.("向量召回 " + candidates.length + " · 过滤后保留 " + ids.length);
  return ids;
}
