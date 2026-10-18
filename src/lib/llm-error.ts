/** One model call. A busy or queued provider should fail here, not retry into a 15-minute hang. */
export const LLM_CALL_TIMEOUT_MS = 3 * 60 * 1000;

export function llmCallSettings() {
  return {
    maxRetries: 0,
    timeout: LLM_CALL_TIMEOUT_MS,
  };
}

const TIMEOUT_MESSAGE = "模型没有在 3 分钟内返回，生成已停止。请稍后再试，或到设置里换一个模型。";
const BUSY_MESSAGE = "模型服务正忙，生成已停止。请稍后再试，或到设置里换一个模型。";
const QUEUE_MESSAGE = "模型排队超时，没有开始处理这次生成，已停止。请稍后再试，或到设置里换一个模型。";

type ErrorNode = {
  name?: string;
  message?: string;
  cause?: unknown;
  responseBody?: string;
  statusCode?: number;
  lastError?: unknown;
  errors?: unknown[];
};

export function formatLlmError(error: unknown): string {
  const nodes = flattenErrors(error);
  const providerMessage = nodes.map(readProviderMessage).find((message) => message);
  if (providerMessage) return toUserMessage(providerMessage);

  if (nodes.some(isTimeoutError)) return TIMEOUT_MESSAGE;

  const apiError = nodes.find((node) => typeof node.responseBody === "string" || typeof node.statusCode === "number");
  if (apiError?.statusCode === 503) return BUSY_MESSAGE;
  if (
    apiError?.message
    && apiError.message !== "Invalid JSON response"
    && apiError.message !== "Failed to process successful response"
  ) {
    return toUserMessage(apiError.message);
  }

  const fallback = nodes.find((node) => typeof node.message === "string" && node.message.length > 0);
  if (!fallback?.message) return "生成失败";
  if (isTimeoutError(fallback)) return TIMEOUT_MESSAGE;
  return toUserMessage(fallback.message);
}

function flattenErrors(error: unknown, seen = new Set<unknown>()): ErrorNode[] {
  const node = asNode(error);
  if (!node || seen.has(error as object)) return [];
  seen.add(error as object);

  const nodes = [node];
  if (Array.isArray(node.errors)) {
    for (const item of node.errors) nodes.push(...flattenErrors(item, seen));
  }
  if (node.lastError != null) nodes.push(...flattenErrors(node.lastError, seen));
  if (node.cause != null) nodes.push(...flattenErrors(node.cause, seen));
  return nodes;
}

function asNode(error: unknown): ErrorNode | null {
  if (!error || typeof error !== "object") return null;
  return error as ErrorNode;
}

function readProviderMessage(error: ErrorNode): string | null {
  return parseProviderBody(error.responseBody);
}

function parseProviderBody(body: string | undefined): string | null {
  if (!body) return null;
  const trimmed = body.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf("{");
  const jsonText = start >= 0 ? trimmed.slice(start) : trimmed;
  try {
    const parsed = JSON.parse(jsonText) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim();
    if (parsed.error && typeof parsed.error === "object" && parsed.error.message?.trim()) {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
  } catch {
    return null;
  }
  return null;
}

function toUserMessage(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim();
  if (/service is too busy|service_unavailable/i.test(text)) return BUSY_MESSAGE;
  if (/900-second timeout|unable to start processing/i.test(text)) return QUEUE_MESSAGE;
  if (/timeout of \d+ms exceeded|operation was aborted due to timeout/i.test(text)) return TIMEOUT_MESSAGE;
  if (text.length > 240) return `${text.slice(0, 240)}…`;
  return text || "生成失败";
}

function isTimeoutError(error: ErrorNode): boolean {
  const name = error.name ?? "";
  const message = error.message ?? "";
  if (name === "TimeoutError" || name === "AbortError") return true;
  return /timeout of \d+ms exceeded|operation was aborted due to timeout/i.test(message);
}
