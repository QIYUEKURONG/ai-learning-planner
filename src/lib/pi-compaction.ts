import { randomUUID } from "node:crypto";
import {
  BACKGROUND_CONTEXT, compact, convertToLlm, createCompactionSummaryMessage,
  DEFAULT_COMPACTION_SETTINGS, estimateContextTokens, estimateTokens, prepareCompaction, shouldCompact,
  withAbortSignal, type AgentMessage, type Entry, type StreamFn,
} from "@earendil-works/pi-agent-core";
import { createModels, type Model } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { LLM_CALL_TIMEOUT_MS } from "@/lib/llm-error";

function contextTokens(messages: AgentMessage[]): number {
  const estimate = estimateContextTokens(messages);
  // Pi's heuristic skips system messages. Provider usage already includes them,
  // but on the first request and after compaction we must include prompt/tool schemas.
  const systemTokens = estimate.lastUsageIndex === null
    ? messages.filter((message) => message.role === "system")
      .reduce((sum, message) => sum + Math.ceil(JSON.stringify(message).length / 4), 0)
    : 0;
  return estimate.tokens + systemTokens;
}

/** Per-run projection. Raw transcript remains available in Agent state and the chat DB. */
export function createPiCompactor(params: {
  enabled: boolean;
  model: Model<string>;
  apiKey: string;
  streamFn: StreamFn;
  onTrace?: (text: string) => void;
  onSummary: (message: import("@earendil-works/pi-ai").AssistantMessage) => void;
}) {
  const { model } = params;
  // Small windows need smaller reserves. Always leave room for output and a useful tail.
  const reserveTokens = Math.max(model.maxTokens,
    Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, Math.floor(model.contextWindow / 4)));
  const settings = {
    enabled: params.enabled,
    reserveTokens,
    keepRecentTokens: Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, Math.floor((model.contextWindow - reserveTokens) / 2)),
  };
  let covered: AgentMessage[] = [];
  let projection: AgentMessage[] = [];
  let failedAtSize = -1;

  return async function prepare(messages: AgentMessage[], signal?: AbortSignal, force = false): Promise<AgentMessage[]> {
    if (!params.enabled) return messages;
    const matches = covered.every((message, index) => messages[index] === message);
    let current = matches && covered.length ? [...projection, ...messages.slice(covered.length)] : messages;
    const tokensBefore = contextTokens(current);
    if (!force && (!shouldCompact(tokensBefore, model.contextWindow, settings) || failedAtSize === messages.length)) return current;
    const system = current.filter((message) => message.role === "system");
    const body = current.filter((message) => message.role !== "system");
    // Preserve the newest message; a giant single prompt cannot be repaired by history compaction.
    if (body.length < 3) return current;
    const entries: Entry[] = body.map((message, index) => ({
      type: "message", id: String(index), parentId: index ? String(index - 1) : null,
      seq: index, timestamp: message.timestamp, message,
    }));
    let preparation = prepareCompaction(entries, settings);
    if (!preparation.ok) throw preparation.error;
    let prepared = preparation.value;
    if (prepared && prepared.messagesToSummarize.length + prepared.turnPrefixMessages.length === 0) {
      // Pi's approximate retention can select an oversized old message. Retry at
      // the newest valid boundary, preserving the final call/result group intact.
      const boundary = body.findLastIndex((message) => message.role !== "toolResult");
      const tailTokens = body.slice(boundary).reduce((sum, message) => sum + estimateTokens(message), 0);
      preparation = prepareCompaction(entries, { ...settings, keepRecentTokens: Math.max(1, tailTokens) });
      if (!preparation.ok) throw preparation.error;
      prepared = preparation.value;
    }
    const retainedTokens = prepared?.retainedTail.reduce((sum, message) => sum + estimateTokens(message), 0) ?? 0;
    if (prepared && (prepared.messagesToSummarize.length + prepared.turnPrefixMessages.length === 0 ||
        retainedTokens >= model.contextWindow - reserveTokens) && body.at(-1)?.role === "toolResult") {
      // A single completed tool batch can exceed the entire window. Summarize
      // the completed batch as a unit and resume with the user's original task.
      const latestUser = body.findLast((message) => message.role === "user");
      if (latestUser?.role === "user" && estimateTokens(latestUser) < model.contextWindow - reserveTokens) {
        const continuation: AgentMessage = { ...latestUser, timestamp: Date.now() };
        entries.push({ type: "message", id: "resume", parentId: entries.at(-1)?.id ?? null,
          seq: entries.length, timestamp: continuation.timestamp, message: continuation });
        preparation = prepareCompaction(entries, { ...settings, keepRecentTokens: 1 });
        if (!preparation.ok) throw preparation.error;
        prepared = preparation.value;
      }
    }
    if (!prepared || prepared.retainedTail.length === 0 ||
        prepared.messagesToSummarize.length + prepared.turnPrefixMessages.length === 0) return current;
    params.onTrace?.(`Pi 被动压缩：当前上下文约 ${tokensBefore} tokens，正在整理早期记录`);
    try {
      // Pi's compact() only requires Models.completeSimple. Route it through the same
      // provider adapters as our Agent, retaining custom endpoints and per-request accounting.
      const models = createModels();
      models.completeSimple = async (summaryModel, context, options) => {
        const stream = await params.streamFn(summaryModel, normalizeContext(context), {
          ...options, apiKey: params.apiKey, maxRetries: 0, timeoutMs: LLM_CALL_TIMEOUT_MS,
        });
        const message = await stream.result();
        params.onSummary(message);
        return message;
      };
      const result = await compact(prepared, models, model,
        "保留学习目标、用户约束、已核实结论、源码路径与行号、未解决的问题。不要将推断变成事实。",
        "off", undefined, undefined, signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT);
      if (!result.ok) throw result.error;
      if (!result.value.summary.trim()) throw new Error("压缩摘要为空");
      // Retained provider usage describes the OLD prompt. Clear it in the projection
      // so Pi estimates the rebuilt context rather than reusing the pre-compaction size.
      const tail = result.value.retainedTail.map((message) => message.role === "assistant"
        ? { ...message, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
        : message);
      const next = [...system, createCompactionSummaryMessage(result.value.summary, tokensBefore, Date.now()), ...tail];
      const tokensAfter = contextTokens(next);
      if (tokensAfter >= tokensBefore) throw new Error("压缩后上下文未缩小");
      covered = [...messages];
      projection = next;
      current = next;
      params.onTrace?.(`Pi 被动压缩完成：约 ${tokensBefore} → ${tokensAfter} tokens`);
      return current;
    } catch (error) {
      failedAtSize = messages.length;
      if (signal?.aborted || force) throw error;
      params.onTrace?.(`Pi 压缩未完成：${error instanceof Error ? error.message : String(error)}；保留原上下文`);
      return current;
    }
  };
}

export { convertToLlm };
export const newPiRunId = () => randomUUID();
