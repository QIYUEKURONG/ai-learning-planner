import { completeVisibleReply } from "@/lib/pi-agent";
import {
  applyChatCompression,
  getChatHistory,
  getConfig,
  type ChatMessage,
} from "@/db/queries";
import {
  ChatCompressError,
  KEEP_RECENT_ROUNDS,
  messagesForTeachingSummary,
  resolveCompressSpan,
  selectAutoCompressSpan,
} from "@/lib/chat-compress-rules";

export {
  ChatCompressError,
  KEEP_RECENT_ROUNDS,
  isHiddenTeachingMessage,
  resolveCompressSpan,
  selectAutoCompressSpan,
  toTeachModelMessages,
} from "@/lib/chat-compress-rules";

function transcriptForSummary(messages: ChatMessage[]): string {
  const lines = messages.filter((message) => message.role !== "supervisor").map((message) => {
    const label = message.compressed || message.role === "system"
      ? "已有摘要"
      : message.role === "user"
        ? "学员"
        : "导师";
    return `${label}：${message.content.trim().slice(0, 800)}`;
  });
  const text = lines.join("\n\n");
  if (text.length <= 14000) return text;
  return `${text.slice(0, 7000)}\n\n……中间已省略……\n\n${text.slice(-5000)}`;
}

export async function summarizeChatSpan(messages: ChatMessage[]): Promise<string> {
  const teachable = messagesForTeachingSummary(messages);
  if (teachable.length === 0) {
    throw new ChatCompressError("没有可压缩的教学对话", 400);
  }
  const text = await completeVisibleReply({
    systemPrompt: `你在压缩一段教学对话，供后续教学继续使用。
只输出摘要正文，用中文，整篇 400 字以内。
格式：
- 分成 2 到 4 段，段与段之间空一行
- 每段开头只用这些小标题之一：在学什么、已经说对、还不熟、还没问完
- 小标题单独一行，下面写两到四句
不要寒暄，不要逐句复述，不要编造原文里没有的内容。`,
    messages: [
      {
        role: "user",
        content: `请压缩下面的对话：\n\n${transcriptForSummary(teachable)}`,
      },
    ],
  });
  const summary = text.trim();
  if (!summary) {
    throw new ChatCompressError("没有生成可保存的摘要", 502);
  }
  return summary.slice(0, 4000);
}

export async function maybeAutoCompressTeachingChat(stageId: string): Promise<boolean> {
  const config = getConfig();
  if (!config.chat_compress_auto_enabled) return false;
  const history = getChatHistory(stageId);
  const span = selectAutoCompressSpan(history, config.chat_compress_after_rounds, KEEP_RECENT_ROUNDS);
  if (!span) return false;
  const summary = await summarizeChatSpan(span);
  applyChatCompression({ stageId, messages: span, summary });
  return true;
}

export async function previewChatCompression(stageId: string, ids: string[]) {
  const history = getChatHistory(stageId);
  const span = resolveCompressSpan(history, ids);
  const summary = await summarizeChatSpan(span);
  return { summary, message_ids: span.map((message) => message.id) };
}

export function confirmChatCompression(stageId: string, ids: string[], summary: string) {
  const text = summary.trim();
  if (!text) {
    throw new ChatCompressError("摘要不能为空");
  }
  const history = getChatHistory(stageId);
  const span = resolveCompressSpan(history, ids);
  try {
    const summaryId = applyChatCompression({
      stageId,
      messages: span,
      summary: text.slice(0, 4000),
    });
    return { ok: true, id: summaryId };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("对话已变化") || message.includes("至少需要")) {
      throw new ChatCompressError(message);
    }
    throw error;
  }
}
