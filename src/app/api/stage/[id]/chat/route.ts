import { NextResponse } from "next/server";
import {
  getStage,
  getPlan,
  getChatHistory,
  expandCoveredMessages,
  isOutlineConfirmed,
  stageRequiresOutlineConfirmation,
} from "@/db/queries";
import {
  ChatCompressError,
  confirmChatCompression,
  previewChatCompression,
} from "@/lib/chat-compress";
import {
  handleTeachChatPost,
  TeachChatValidationError,
  validateTeachChatRequest,
} from "@/lib/teach-chat-handler";
import { streamNdjson } from "@/lib/agent-stream";
import { formatLlmError } from "@/lib/llm-error";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const idsParam = new URL(_request.url).searchParams.get("ids");
    if (idsParam) {
      const ids = idsParam.split(",").slice(0, 200);
      return NextResponse.json(expandCoveredMessages(id, ids));
    }
    const history = getChatHistory(id);
    return NextResponse.json(history);
  } catch (e) {
    console.error("[stage/chat] GET failed:", e);
    return NextResponse.json({ error: "获取对话失败" }, { status: 500 });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const stage = getStage(id);
    if (!stage) {
      return NextResponse.json({ error: "Stage not found" }, { status: 404 });
    }

    const plan = getPlan(stage.plan_id);
    let body: {
      message?: string;
      action?: string;
      message_ids?: string[];
      summary?: string;
    };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "请求格式无效" }, { status: 400 });
    }

    if (body.action === "preview-compress" || body.action === "confirm-compress") {
      if (stage.status === "locked") {
        return NextResponse.json({ error: "该阶段尚未解锁" }, { status: 403 });
      }
      if (stageRequiresOutlineConfirmation(stage) && !isOutlineConfirmed(stage)) {
        return NextResponse.json({ error: "请先确认本阶段学习大纲后再压缩对话" }, { status: 403 });
      }
      try {
        if (body.action === "preview-compress") {
          const preview = await previewChatCompression(id, body.message_ids || []);
          return NextResponse.json(preview);
        }
        const saved = confirmChatCompression(id, body.message_ids || [], body.summary || "");
        return NextResponse.json(saved);
      } catch (compressError) {
        if (compressError instanceof ChatCompressError) {
          return NextResponse.json({ error: compressError.message }, { status: compressError.status });
        }
        console.error("[stage/chat] compress failed:", compressError);
        return NextResponse.json({ error: formatLlmError(compressError) }, { status: 500 });
      }
    }

    const message = body.message || "";
    validateTeachChatRequest({ stage, message });
    return streamNdjson(async (send) => {
      const result = await handleTeachChatPost({
        stageId: id,
        stage,
        plan,
        message,
        signal: request.signal,
        onSupervisorTool: entry => send({ type: "supervisor-tool", entry }),
        onTutorReply: (content) => send({ type: "tutor", content }),
        onTrace: (text) => send({ type: "trace", text }),
      });
      send({
        type: "done",
        role: result.role,
        content: result.content,
        compressed: result.compressed === true,
        supervisor: result.supervisor,
        supervisorLog: result.supervisorLog,
      });
    });
  } catch (e) {
    if (e instanceof TeachChatValidationError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    console.error("[stage/chat] POST failed:", e);
    return NextResponse.json({ error: formatLlmError(e) }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const stage = getStage(id);
    if (!stage) {
      return NextResponse.json({ error: "Stage not found" }, { status: 404 });
    }
    const { clearChatHistory } = await import("@/db/queries");
    clearChatHistory(id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[stage/chat] DELETE failed:", e);
    return NextResponse.json({ error: "清空对话失败" }, { status: 500 });
  }
}
