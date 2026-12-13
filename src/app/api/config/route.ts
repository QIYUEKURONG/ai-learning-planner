import { parseSupervisorObservers } from "@/lib/supervisor-settings";
import { NextResponse } from "next/server";
import { getConfig, updateConfig } from "@/db/queries";
import { findPiProfile, parsePiProfiles } from "@/lib/pi-settings";

export async function GET() {
  const config = getConfig();
  return NextResponse.json({
    ...config,
    llm_api_key: config.llm_api_key ? "••••" + config.llm_api_key.slice(-4) : "",
    proxy_password: config.proxy_password ? "••••" : "",
    tavily_api_key: config.tavily_api_key ? "••••" + config.tavily_api_key.slice(-4) : "",
    validator_llm_api_key: config.validator_llm_api_key
      ? "••••" + config.validator_llm_api_key.slice(-4)
      : "",
    supervisor_llm_api_key: config.supervisor_llm_api_key
      ? "••••" + config.supervisor_llm_api_key.slice(-4)
      : "",
  });
}

export async function PUT(request: Request) {
  const body = await request.json();
  const updates: Record<string, unknown> = { ...body };
  if (typeof updates.llm_api_key === "string" && updates.llm_api_key.includes("••••")) {
    delete updates.llm_api_key;
  }
  if (typeof updates.validator_llm_api_key === "string" && updates.validator_llm_api_key.includes("••••")) {
    delete updates.validator_llm_api_key;
  }
  if (typeof updates.supervisor_llm_api_key === "string" && updates.supervisor_llm_api_key.includes("••••")) {
    delete updates.supervisor_llm_api_key;
  }
  if (typeof updates.tavily_api_key === "string" && updates.tavily_api_key.includes("••••")) {
    delete updates.tavily_api_key;
  }
  try {
    if ("pi_compaction_enabled" in updates && typeof updates.pi_compaction_enabled !== "boolean") {
      throw new Error("被动压缩开关必须是布尔值");
    }
    if ("supervisor_observers" in updates) updates.supervisor_observers = parseSupervisorObservers(updates.supervisor_observers);
    if ("pi_model_profiles" in updates) updates.pi_model_profiles = parsePiProfiles(updates.pi_model_profiles);
    const merged = { ...getConfig(), ...updates };
    if (merged.pi_compaction_enabled && !findPiProfile(
      merged.pi_model_profiles, merged.llm_provider, merged.llm_model, merged.llm_base_url,
    )) throw new Error("请先为当前主模型保存上下文窗口与输出上限配置，再开启 Agent 被动压缩");
    updateConfig(updates);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "配置无效" }, { status: 400 });
  }
  return NextResponse.json({ success: true });
}
