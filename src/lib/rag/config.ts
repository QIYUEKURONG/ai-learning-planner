import { createHash } from "node:crypto";
import { getDb } from "@/db/schema";

const defaults = { bm25K: 20, vectorK: 20, fusionK: 15, finalK: 5 };

export type VectorConfig = {
  minSimilarity: number;
  enabled: boolean; endpoint: string; embedding: string; model: string; key: string; token: string;
} & typeof defaults;

export function currentConfig(): VectorConfig {
  const db = getDb();
  db.exec("CREATE TABLE IF NOT EXISTS rag_connection (id INTEGER PRIMARY KEY, config TEXT NOT NULL)");
  const row = db.prepare("SELECT config FROM rag_connection WHERE id=1").get() as {config: string} | undefined;
  if (row) return { ...defaults, minSimilarity: 0.3, ...JSON.parse(row.config) };
  const endpoint = process.env.RAG_MILVUS_URL || "";
  const embedding = process.env.RAG_EMBEDDING_URL || "";
  const model = process.env.RAG_EMBEDDING_MODEL || "";
  return { ...defaults, minSimilarity: 0.3, enabled: !!(endpoint && embedding && model), endpoint: endpoint || "http://127.0.0.1:19530",
    embedding: embedding || "http://127.0.0.1:11434/v1/embeddings", model: model || "qwen3-embedding:0.6b",
    key: process.env.RAG_EMBEDDING_KEY || "", token: process.env.RAG_MILVUS_TOKEN || "" };
}

export type RankConfig = { enabled: boolean; url: string; model: string; key: string; minScore: number | null };

export function currentRank(): RankConfig {
  currentConfig();
  const row = getDb().prepare("SELECT config FROM rag_connection WHERE id=2").get() as {config: string} | undefined;
  if (row) return { minScore: null, ...JSON.parse(row.config) };
  const url = process.env.RAG_RERANK_URL || "";
  const model = process.env.RAG_RERANK_MODEL || "";
  return { enabled: !!(url && model), url, model, key: process.env.RAG_RERANK_KEY || "", minScore: null };
}

export function validateRank(input: RankConfig): RankConfig {
  const saved = currentRank();
  if (input.enabled === false) return { ...saved, enabled: false };
  if (input.enabled !== true || !input.model.trim() || !input.url.trim()) throw new Error("请填写精排接口和模型名称");
  const url = address(input.url);
  const minScore = input.minScore === undefined ? saved.minScore : input.minScore;
  if (minScore !== null && !Number.isFinite(minScore)) throw new Error("精排阈值必须是有效数字");
  return { enabled: true, url, model: input.model.trim(), minScore, key: input.key.trim() || (url === saved.url ? saved.key : "") };
}

export function versionOf(config: VectorConfig) {
  return createHash("sha256").update(JSON.stringify([config.endpoint, config.embedding, config.model])).digest("hex").slice(0, 20);
}

function address(raw: string) {
  const url = new URL(raw);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    || url.username || url.password || url.search || url.hash) throw new Error("仅支持本机 HTTP 或远端 HTTPS，地址不能含密钥或参数");
  return url.href.replace(/\/$/, "");
}

export function validated(input: VectorConfig) {
  const saved = currentConfig();
  const endpoint = address(input.endpoint);
  const embedding = address(input.embedding);
  const model = input.model.trim();
  if (!model || typeof input.enabled !== "boolean") throw new Error("请填写模型名称");
  const minSimilarity = input.minSimilarity === undefined ? saved.minSimilarity : input.minSimilarity;
  if (!Number.isFinite(minSimilarity) || minSimilarity < -1 || minSimilarity > 1) throw new Error("余弦相似度阈值应在 -1 到 1 之间");
  const limits = { ...defaults };
  for (const field of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const value = input[field] === undefined ? saved[field] : input[field];
    const max = field === "finalK" ? 20 : 100;
    if (!Number.isInteger(value) || value < 1 || value > max) throw new Error("Top K 必须为 1–" + max + " 的整数");
    limits[field] = value;
  }
  if (limits.finalK > limits.fusionK) throw new Error("最终返回数不能超过融合候选数");
  return { ...limits, enabled: input.enabled, endpoint, embedding, model, minSimilarity,
    key: input.key.trim() || (embedding === saved.embedding ? saved.key : ""),
    token: input.token.trim() || (endpoint === saved.endpoint ? saved.token : "") };
}
