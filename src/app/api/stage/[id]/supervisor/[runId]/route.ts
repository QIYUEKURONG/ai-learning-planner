import fs from "node:fs";
import path from "node:path";
import { getStage } from "@/db/queries";
import { supervisorDirectory } from "@/lib/supervisor";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  const { id, runId } = await params;
  try {
    if (!getStage(id)) return new Response("阶段不存在", { status: 404 });
    const dir = supervisorDirectory(id, runId);
    const files = fs.readdirSync(dir).filter((name) => /^\d{2}-[a-zA-Z0-9_-]+\.md$/.test(name)).sort();
    return new Response(files.map((name) => `文件：${name}\n\n${fs.readFileSync(path.join(dir, name), "utf8")}`).join("\n\n---\n\n"), {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return new Response("报告不存在或不可读取", { status: 404 });
  }
}
