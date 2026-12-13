export const KEEP_RECENT_ROUNDS = 4;

export class ChatCompressError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface CompressibleMessage {
  id: string;
  role: "user" | "assistant" | "system" | "supervisor";
  content: string;
  compressed: boolean;
}

export function isHiddenTeachingMessage(message: { role: string; content: string }): boolean {
  return (
    (message.role === "user" && message.content === "开始学习") ||
    (message.role === "assistant" && !message.content.trim())
  );
}

type HistoryItem<T extends CompressibleMessage> = {
  kind: "summary" | "round" | "loose";
  messages: T[];
};

function isSummaryMessage(message: CompressibleMessage): boolean {
  return message.compressed || message.role === "system";
}

function isSupervisorMessage(message: CompressibleMessage): boolean {
  return message.role === "supervisor";
}

export function groupTeachingHistory<T extends CompressibleMessage>(messages: T[]): HistoryItem<T>[] {
  const items: HistoryItem<T>[] = [];
  let index = 0;
  while (index < messages.length) {
    const message = messages[index];
    if (isSummaryMessage(message)) {
      items.push({ kind: "summary", messages: [message] });
      index += 1;
      continue;
    }
    if (message.role === "user") {
      const pair = [message];
      const next = messages[index + 1];
      if (next && next.role === "assistant" && !isSummaryMessage(next)) {
        pair.push(next);
        index += 2;
        const note = messages[index];
        if (note && isSupervisorMessage(note)) {
          pair.push(note);
          index += 1;
        }
      } else {
        index += 1;
      }
      items.push({ kind: "round", messages: pair });
      continue;
    }
    if (isSupervisorMessage(message)) {
      items.push({ kind: "loose", messages: [message] });
      index += 1;
      continue;
    }
    items.push({ kind: "loose", messages: [message] });
    index += 1;
  }
  return items;
}

/** Messages older than the last kept rounds, once the thread reaches the threshold. */
export function selectAutoCompressSpan<T extends CompressibleMessage>(
  messages: T[],
  afterRounds: number,
  keepRecentRounds = KEEP_RECENT_ROUNDS,
): T[] | null {
  const items = groupTeachingHistory(messages);
  const roundIndexes = items.flatMap((item, index) => (item.kind === "round" ? [index] : []));
  if (roundIndexes.length < afterRounds) return null;
  const keepFrom = roundIndexes[Math.max(0, roundIndexes.length - keepRecentRounds)];
  if (keepFrom <= 0) return null;
  const span = items.slice(0, keepFrom).flatMap((item) => item.messages);
  if (span.length < 2) return null;
  return span;
}

export function resolveCompressSpan<T extends CompressibleMessage>(history: T[], ids: string[]): T[] {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (unique.length < 2) {
    throw new ChatCompressError("至少选择 2 条消息");
  }
  if (unique.length > 200) {
    throw new ChatCompressError("一次最多压缩 200 条消息");
  }
  const indexById = new Map(history.map((message, index) => [message.id, index]));
  const indexes: number[] = [];
  for (const id of unique) {
    const index = indexById.get(id);
    if (index === undefined) {
      throw new ChatCompressError("有消息不在当前对话里，请刷新后再试");
    }
    indexes.push(index);
  }
  indexes.sort((a, b) => a - b);
  const span = history.slice(indexes[0], indexes[indexes.length - 1] + 1);
  const selected = new Set(unique);
  const hole = span.some((message) => !selected.has(message.id) && !isHiddenTeachingMessage(message));
  if (hole) {
    throw new ChatCompressError("请选择一段连续的消息");
  }
  if (span.length < 2) {
    throw new ChatCompressError("至少选择 2 条消息");
  }
  return span;
}

export function messagesForTeachingSummary<T extends CompressibleMessage>(messages: T[]): T[] {
  return messages.filter((message) => !isSupervisorMessage(message));
}

export function toTeachModelMessages<T extends CompressibleMessage>(
  history: T[],
): { role: "user" | "assistant"; content: string }[] {
  return history.flatMap((message) => {
    if (isSupervisorMessage(message)) return [];
    if (isSummaryMessage(message)) {
      return [{
        role: "user" as const,
        content: `【此前对话摘要】下面是更早对话的压缩结果。把它当作已经发生的上下文，不要向学员复述这段摘要。\n${message.content}`,
      }];
    }
    return [{
      role: message.role === "assistant" ? "assistant" as const : "user" as const,
      content: message.content,
    }];
  });
}
