export interface SupervisorObserver {
  id: string;
  name: string;
  enabled: boolean;
  instructions: string;
  model: string;
  sourceAccess: boolean;
  maxToolCalls: number;
  maxOutputTokens: number;
}

export const DEFAULT_SUPERVISOR_OBSERVERS: SupervisorObserver[] = [
  { id: "credibility", name: "可信度与可行性", enabled: true, model: "", sourceAccess: true, maxToolCalls: 6, maxOutputTokens: 2048,
    instructions: "检查事实、源码引用和方案可行性，明确成立前提。没有原始依据的内容标记为未验证，不要凭印象判错。" },
  { id: "optimization", name: "解法优化", enabled: true, model: "", sourceAccess: true, maxToolCalls: 4, maxOutputTokens: 2048,
    instructions: "寻找更适合当前问题与学员水平的解法，说明收益、代价和适用条件。不要把个人偏好当成更优方案。" },
  { id: "clarity", name: "逻辑与清晰性", enabled: true, model: "", sourceAccess: false, maxToolCalls: 1, maxOutputTokens: 2048,
    instructions: "检查是否回答问题、推导是否连贯、术语是否解释清楚、是否适合学员水平。不要仅做文字润色。" },
];

export function parseSupervisorObservers(value: unknown): SupervisorObserver[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 6) throw new Error("监督观察 Agent 数量须为 1–6 个");
  const seen = new Set<string>();
  const result = value.map((entry: SupervisorObserver) => {
    if (!entry || typeof entry.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(entry.id) || seen.has(entry.id)) throw new Error("观察 Agent 编号无效或重复");
    seen.add(entry.id);
    if (typeof entry.name !== "string" || !entry.name.trim() || entry.name.length > 60 ||
      typeof entry.instructions !== "string" || !entry.instructions.trim() || entry.instructions.length > 4000 ||
      typeof entry.model !== "string" || entry.model.length > 200 ||
      typeof entry.enabled !== "boolean" || typeof entry.sourceAccess !== "boolean" ||
      !Number.isInteger(entry.maxToolCalls) || entry.maxToolCalls < 1 || entry.maxToolCalls > 8 ||
      !Number.isInteger(entry.maxOutputTokens) || entry.maxOutputTokens < 512 || entry.maxOutputTokens > 4096) throw new Error("观察 Agent 配置无效：请检查名称、职责、模型、读取次数（1–8）与输出上限（512–4096）");
    return { id: entry.id, name: entry.name.trim(), enabled: entry.enabled, instructions: entry.instructions.trim(),
      model: entry.model.trim(), sourceAccess: entry.sourceAccess, maxToolCalls: entry.maxToolCalls, maxOutputTokens: entry.maxOutputTokens };
  });
  if (!result.some((entry) => entry.enabled)) throw new Error("请至少启用一个观察 Agent");
  return result;
}

export interface ObserverReport {
  verdict: "pass" | "issues" | "uncertain" | "failed";
  summary: string;
  findings: { quote: string; issue: string; evidence: string; suggestion: string }[];
}

export function parseObserverReport(value: unknown): ObserverReport {
  if (!value || typeof value !== "object") throw new Error("观察报告不是对象");
  const r = value as ObserverReport;
  if (!["pass", "issues", "uncertain"].includes(r.verdict) || typeof r.summary !== "string" || !r.summary.trim() || r.summary.length > 3000 ||
      !Array.isArray(r.findings) || r.findings.length > 8 || (r.verdict === "issues" && r.findings.length === 0) || (r.verdict === "pass" && r.findings.length > 0)) throw new Error("观察报告缺少合法状态或问题条目");
  const findings = r.findings.map((f) => {
    for (const key of ["quote", "issue", "evidence", "suggestion"] as const) {
      if (typeof f?.[key] !== "string" || !f[key].trim() || f[key].length > 2000) throw new Error("观察报告的问题、依据或建议不完整");
    }
    return { quote: f.quote, issue: f.issue, evidence: f.evidence, suggestion: f.suggestion };
  });
  return { verdict: r.verdict, summary: r.summary, findings };
}
