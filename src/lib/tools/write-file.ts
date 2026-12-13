import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Type, type TSchema } from "typebox";
import { dataDir } from "@/lib/local-source";
import { adapt, defineTool, type ToolListener } from "./executor";

export function supervisorDirectory(stageId: string, runId: string) {
  if (![stageId, runId].every(id => /^[a-zA-Z0-9_-]{1,100}$/.test(id))) throw new Error("审查编号无效");
  return path.join(dataDir(), "supervisor", stageId, runId);
}

export function createReportDirectory(stageId: string, runId: string) {
  const dir = supervisorDirectory(stageId, runId);
  for (const folder of [path.dirname(path.dirname(dir)), path.dirname(dir), dir]) {
    try {
      fs.mkdirSync(folder, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || folder === dir) throw error;
    }
    if (!fs.lstatSync(folder).isDirectory()) throw new Error("报告目录无效");
  }
  return dir;
}

type Target = { role: "dispatcher"; file: string } | { role: "supervisor" }
  | { role: "observer"; index: number; id: string };

export function writeFileTool(
  scope: { stageId: string; runId: string; onTrace?: (line: string) => void; onTool?: ToolListener },
  target: Target,
  parameters: TSchema,
  render: (args: unknown) => string,
) {
  const dir = supervisorDirectory(scope.stageId, scope.runId);
  const file = target.role === "supervisor" ? "90-conclusion.md" : target.role === "dispatcher"
    ? target.file : String(target.index + 1).padStart(2, "0") + "-" + target.id + ".md";
  if (!/^0[1-6]-[a-zA-Z0-9_-]{1,64}\.md$/.test(file) &&
      !(target.role !== "observer" && file === "90-conclusion.md") &&
      !(target.role === "dispatcher" && file === "00-task.json")) throw new Error("报告文件名无效");
  const agent = target.role === "observer" ? "observer:" + target.id : target.role;
  let saved: string | undefined;
  const tool = adapt(defineTool({
    name: "write_file", label: "写入监督文件", parameters,
    description: "提交本轮最终结果到 " + file + "。只能提交一次，不接受路径参数。",
    async execute(_, args, signal) {
      if (saved !== undefined) throw new Error("已提交");
      const content = render(args);
      if (!content.trim()) throw new Error("内容不能为空");
      const temp = path.join(dir, randomUUID() + ".tmp");
      const fd = fs.openSync(temp, "wx", 0o600);
      try {
        try {
          fs.writeFileSync(fd, content, "utf8");
        } finally {
          fs.closeSync(fd);
        }
        signal?.throwIfAborted();
        fs.linkSync(temp, path.join(dir, file));
        saved = content;
      } finally {
        fs.unlinkSync(temp);
      }
      scope.onTrace?.("write_file · " + file + " 已保存");
      return { content: [{ type: "text", text: "已保存 " + file }], details: { file, bytes: Buffer.byteLength(content) } };
    },
  }, "reports.write"), {
    agent, file, onTool: scope.onTool, runId: scope.runId, names: ["write_file"], permissions: new Set(["reports.write"]),
    healthy: () => [dir, path.dirname(dir), path.dirname(path.dirname(dir))]
      .every(folder => fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true),
  });
  return { tool, file, saved: () => saved };
}

export async function writeSystemFile(scope: Parameters<typeof writeFileTool>[0], file: string, content: string) {
  const writer = writeFileTool(scope, { role: "dispatcher", file }, Type.Object({}), () => content);
  await writer.tool.execute(randomUUID(), {});
}
