import { z } from "zod";
import { getDb } from "@/db/schema";
import { getPlan } from "@/db/queries";
import { registry, selection, customTools } from "@/lib/tools/registry";

const schema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  label: z.string().trim().min(1).max(40),
  topic: z.string().trim().min(1).max(60).regex(/^[\p{L}\p{N} .+#_-]+$/u),
  scope: z.enum(["personal","plan"]),
  timeout_s: z.number().int().min(1).max(90),
  attempts: z.number().int().min(1).max(3)
}).strict();

export function GET() {
  const custom = new Set(customTools().map(row => row.name));
  const tools = [...registry().values()].map(tool => ({
    ...tool, handler: undefined, custom: custom.has(tool.name)
  }));
  const logs = getDb().prepare("SELECT * FROM tool_execution_log ORDER BY id DESC LIMIT 30").all();
  return Response.json({tools, logs}, {headers: {"Cache-Control":"no-store"}});
}

export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({error:"请检查标识、主题、超时及尝试次数"}, {status:400});
  const { name,label,topic,scope,timeout_s,attempts } = parsed.data;
  if (registry().has(name) || name === "read_reports" || name === "write_file") return Response.json({error:"工具标识已存在"}, {status:409});
  getDb().prepare("INSERT INTO custom_tool(name,label,topic,scope,timeout_s,attempts) VALUES (?,?,?,?,?,?)")
    .run(name,label,topic,scope,timeout_s,attempts);
  return Response.json({name},{status:201});
}

export async function PUT(request: Request) {
  const data = await request.json().catch(() => null);
  const plan = typeof data?.plan === "string" && getPlan(data.plan);
  if (!plan || !Array.isArray(data.names)) return Response.json({error:"计划或工具列表无效"}, {status:400});
  let names;
  try {
    names = selection(data.names, ["code","book"].includes(plan.source_type));
  } catch {
    return Response.json({error:"工具不可用或超出 32 个"}, {status:400});
  }
  getDb().prepare("UPDATE learning_plan SET tool_names=? WHERE id=?").run(JSON.stringify(names),plan.id);
  return Response.json({names});
}
