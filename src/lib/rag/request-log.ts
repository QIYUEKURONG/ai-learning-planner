export type LogStep = {
  channel?: "bm25" | "vector" | "fusion";
  scope?: string;
  title: string;
  detail: string;
  state: "完成" | "跳过" | "回退" | "失败" | "开始";
  ms: number;
  rows?: string[];
  payload?: { model: string; input: string[] };
  vector?: number[];
};

export type Reporter = (entry: LogStep) => void;

export function step(report: Reporter | undefined, start: number, title: string, detail: string,
  state: LogStep["state"] = "完成", rows?: string[], extra?: Pick<LogStep, "payload" | "vector">) {
  report?.({ title, detail, state, ms: Math.round((performance.now() - start) * 1000) / 1000, rows, ...extra });
}

export function safeReason(error: unknown) {
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return "请求超时";
    if (/^(检索服务 HTTP |精排服务 HTTP |向量服务异常 )\d+$/.test(error.message)) return error.message;
    if (error.message === "向量格式错误") return error.message;
    if (error.message === "fetch failed") return "连接失败";
  }
  return "请求失败或响应格式不符";
}
