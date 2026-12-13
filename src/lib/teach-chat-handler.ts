import type { ToolEvent, ToolListener } from "@/lib/tools/executor";
import { defaultTools, fileTools } from "@/lib/tool-defaults";
import { readableSourceRoot } from "@/lib/local-source";
import { agentLoopBudget, runLocalAgent } from "@/lib/pi-agent";
import {
  getChatHistory,
  addChatMessage,
  isOutlineConfirmed,
  stageRequiresOutlineConfirmation,
  markLearningItemComplete,
  updateStage,
  type LearningPlan,
  type Stage,
} from "@/db/queries";
import { maybeAutoCompressTeachingChat, toTeachModelMessages } from "@/lib/chat-compress";
import { knowledgeContext } from "@/lib/rag/store";
import { composeTeachingSystemPrompt } from "@/lib/prompt-composer";
import { selectGroundedSources } from "@/lib/source-selector";
import type { GroundedSourceBundle, LearningMode, StageOutline } from "@/lib/learning-types";
import { stageOutlineSchema } from "@/lib/learning-types";
import { reviewTutorReply } from "@/lib/supervisor";

export class TeachChatValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function parseStoredOutline(stage: Stage): StageOutline | null {
  if (!stage.outline_json) return null;
  try {
    const parsed = JSON.parse(stage.outline_json);
    const result = stageOutlineSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function validateTeachChatRequest(params: {
  stage: Stage;
  message: string | undefined;
}): void {
  const { stage, message } = params;
  if (!message?.trim()) {
    throw new TeachChatValidationError("消息不能为空", 400);
  }
  if (stage.status === "locked") {
    throw new TeachChatValidationError("该阶段尚未解锁", 403);
  }
  if (stageRequiresOutlineConfirmation(stage) && !isOutlineConfirmed(stage)) {
    throw new TeachChatValidationError(
      "请先确认本阶段学习大纲后再开始教学对话",
      403
    );
  }
}

export function buildSourceBundle(params: {
  plan: LearningPlan | null;
  stage: Stage;
  outline: StageOutline | null;
}): GroundedSourceBundle | null {
  if (!params.plan || params.plan.source_type !== "code" || !params.plan.source_path) {
    return null;
  }
  return selectGroundedSources({
    sourceRoot: params.plan.source_path,
    allFilePaths: params.plan.source_files || [],
    outline: params.outline,
    summaryText: params.stage.summary_text,
    keywords: [...params.stage.key_topics, ...params.stage.title.split(/[\s:：\-_/]+/)],
  });
}

export async function handleTeachChatPost(params: {
  stageId: string;
  stage: Stage;
  plan: LearningPlan | null;
  message: string;
  onTrace?: (text: string) => void;
  onSupervisorTool?: ToolListener;
  onTutorReply?: (text: string) => void;
  signal?: AbortSignal;
}): Promise<{
  role: "assistant";
  content: string;
  compressed?: boolean;
  sources?: GroundedSourceBundle;
  supervisor?: string;
  supervisorLog?: ToolEvent[];
}> {
  validateTeachChatRequest({ stage: params.stage, message: params.message });

  const learningMode = (params.plan?.learning_mode || "business") as LearningMode;
  const outline = parseStoredOutline(params.stage);
  const selected = params.plan?.tool_names ?? defaultTools(!!params.plan?.source_path);
  const sourceRoot = selected.some(name => fileTools.includes(name)) ? readableSourceRoot(params.plan) : null;
  const sourceBundle = sourceRoot && selected.includes("read_file") ? buildSourceBundle({
    plan: params.plan,
    stage: params.stage,
    outline,
  }) : null;

  const systemPrompt = composeTeachingSystemPrompt({
    plan: params.plan,
    stage: params.stage,
    learningMode,
    outline,
    sourceBundle,
  }) + await knowledgeContext(params.message + " " + params.stage.title, params.stage.plan_id, "teach", undefined, selected.includes("search_knowledge"));

  let compressed = false;
  try {
    compressed = await maybeAutoCompressTeachingChat(params.stageId);
    if (compressed) params.onTrace?.("较早的对话已压成一条摘要");
  } catch (compressError) {
    console.error("Teach chat auto compress failed:", compressError);
    params.onTrace?.("自动压缩没有完成，本次仍使用未压缩的记录");
  }

  // Persist user message only after validation passed. It stays outside this compression.
  addChatMessage(params.stageId, "user", params.message);

  const history = getChatHistory(params.stageId);
  const chatMessages = toTeachModelMessages(history);

  if (!sourceRoot && selected.some(name => fileTools.includes(name))) params.onTrace?.("材料目录不可用，文件工具已跳过");
  const materialNote = params.plan?.source_type === "book"
    ? "\n本地书籍全文在 book.txt。讲解前用工具分段阅读，不要只凭书名发挥。"
    : params.plan?.source_type === "code"
      ? "\n当前目录就是学员的代码仓库。材料里没出现的文件，用工具打开后再讲。"
      : "";
  const priorMessages = chatMessages.slice(0, -1);
  const latestMessage = chatMessages[chatMessages.length - 1]?.content || params.message;

  const { text } = await runLocalAgent({
    root: sourceRoot || undefined,
    planId: params.stage.plan_id,
    selected,
    signal: params.signal,
    systemPrompt: systemPrompt + (sourceRoot && selected.includes("read_file") ? materialNote : ""),
    prompt: latestMessage,
    history: priorMessages,
    ...agentLoopBudget("chat"),
    onTrace: params.onTrace,
  });

  if (!text.trim()) {
    throw new Error("模型没有返回可显示的回复");
  }

  addChatMessage(params.stageId, "assistant", text);
  params.onTutorReply?.(text);

  let supervisor: string | undefined;
  const supervisorLog: ToolEvent[] = [];
  if (params.plan?.supervisor_enabled) {
    params.onTrace?.("监督官正在检查这次回复");
    const comment = await reviewTutorReply({
      onTool: event => {
        supervisorLog.push(event);
        params.onSupervisorTool?.(event);
      },
      stageId: params.stageId,
      stage: params.stage,
      selected,
      sourceRoot: sourceRoot || undefined,
      history: priorMessages,
      onTrace: params.onTrace,
      signal: params.signal,
      studentMessage: params.message,
      tutorReply: text,
    });
    if (comment) {
      addChatMessage(params.stageId, "supervisor", comment, supervisorLog);
      supervisor = comment;
      params.onTrace?.("监督官已写完这次检查");
    }
  }

  if (!params.stage.learning_started_at) {
    updateStage(params.stage.id, { learning_started_at: new Date().toISOString() });
  }

  return {
    role: "assistant",
    content: text,
    compressed,
    sources: sourceBundle ?? undefined,
    supervisor,
    supervisorLog: supervisor ? supervisorLog : undefined,
  };
}

export function markAssessmentCheckpoint(stageId: string, passed: boolean, skipped: boolean) {
  if (skipped) {
    markLearningItemComplete(stageId, "assessment_skip");
  } else if (passed) {
    markLearningItemComplete(stageId, "assessment_pass");
  }
}
