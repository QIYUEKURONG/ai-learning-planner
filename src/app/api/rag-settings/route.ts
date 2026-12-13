import { currentConfig, currentRank, validateRank, validated, versionOf } from "@/lib/rag/config";
import { ragDb } from "@/lib/rag/store";
import { probe, syncVectors, rerank } from "@/lib/rag/vector";

const eligible = "(kind='card' OR plan IN (SELECT plan FROM rag_setting WHERE enabled=1))";

export function GET() {
  const config = currentConfig();
  const count = ragDb().prepare("SELECT count(*) total, count(CASE WHEN vector_version=? THEN 1 END) synced FROM rag_item WHERE " + eligible).get(versionOf(config)) as { total: number; synced: number };
  const rank = currentRank();
  return Response.json({ rank: { ...rank, key: "" }, hasRankKey: !!rank.key,
    config: { ...config, token: "", key: "" }, hasKey: !!config.key, hasToken: !!config.token, ...count });
}

export async function POST(request: Request) {
  try {
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw new Error("需要 JSON");
    const { action, config } = await request.json();
    const db = ragDb();
    if (action === "testRank" || action === "saveRank") {
      const rank = validateRank(config);
      if (action === "testRank") {
        let scored = false;
        const order = await rerank("什么是缓存？", ["缓存可减少重复计算。", "树木需要阳光。"], rank,
          rows => { scored = rows.every(row => Number.isFinite(row.relevance_score ?? row.score)); });
        if (!order?.length) throw new Error("精排测试失败，需要 results[].index 格式");
        if (rank.minScore !== null && !scored) throw new Error("该接口未返回完整数值分数，无法按阈值过滤");
        return Response.json({ message: "精排接口可用 · 收到 " + order.length + " 条结果" });
      }
      db.prepare("INSERT OR REPLACE INTO rag_connection VALUES(2,?)").run(JSON.stringify(rank));
      return GET();
    }
    if (action === "rebuild") {
      const saved = currentConfig();
      if (!saved.enabled) throw new Error("请先保存启用配置");
      const groups = db.prepare("SELECT DISTINCT kind,plan FROM rag_item WHERE " + eligible).all() as { kind: string; plan: string }[];
      db.prepare("UPDATE rag_item SET vector_version='' WHERE " + eligible).run();
      for (const group of groups) {
        if (versionOf(currentConfig()) !== versionOf(saved)) throw new Error("配置已更改，已停止");
        await syncVectors(group.kind, group.plan);
      }
      return GET();
    }
    const value = validated(config);
    if (action === "embed" || action === "milvus") return Response.json({ message: await probe(value, action) });
    if (action !== "save") throw new Error("操作无效");
    db.prepare("INSERT OR REPLACE INTO rag_connection VALUES(1,?)").run(JSON.stringify(value));
    if (value.enabled && process.connected && process.env.ELECTRON_RUN_AS_NODE === "1") {
      process.send?.({ type: "planner:rag-saved" }, () => {});
    }
    return GET();
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
}
