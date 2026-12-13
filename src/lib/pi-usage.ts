import { randomUUID } from "node:crypto";
import { calculateCost, type Model, type Usage } from "@earendil-works/pi-ai";
import { getDb } from "@/db/schema";
import { hasKnownPiPrice, type PiModelProfile } from "@/lib/pi-settings";

export function recordPiUsage(params: {
  runId: string;
  purpose: "agent" | "compaction" | "supervisor" | "observer";
  model: Model<string>;
  usage: Usage;
  profile?: PiModelProfile;
}) {
  const { runId, purpose, model, usage, profile } = params;
  const cost = calculateCost(model, usage);
  const estimatedUsd = hasKnownPiPrice(profile, usage) && usage.totalTokens > 0 ? cost.total : null;
  getDb().prepare(`INSERT INTO pi_usage
    (id, run_id, purpose, provider, model, base_url, usage_json, price_json, estimated_usd)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(randomUUID(), runId, purpose, model.provider, model.id, model.baseUrl,
      JSON.stringify(usage), profile ? JSON.stringify(profile) : null, estimatedUsd);
  return estimatedUsd;
}

export function getPiUsageReport() {
  const db = getDb();
  const totals = db.prepare(`SELECT purpose, COUNT(*) AS calls,
    SUM(COALESCE(estimated_usd, 0)) AS known_usd,
    SUM(CASE WHEN estimated_usd IS NULL THEN 1 ELSE 0 END) AS unknown_calls
    FROM pi_usage GROUP BY purpose`).all();
  const recent = db.prepare(`SELECT purpose, provider, model, usage_json, estimated_usd, created_at
    FROM pi_usage ORDER BY rowid DESC LIMIT 20`).all();
  return { totals, recent };
}
