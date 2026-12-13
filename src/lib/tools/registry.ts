import type { AgentTool } from "@earendil-works/pi-agent-core";
import { getDb } from "@/db/schema";
import { getStagesByPlan } from "@/db/queries";
import { search, evidence, ragDb, type Item } from "@/lib/rag/store";
import { defaultTools, fileTools } from "@/lib/tool-defaults";
import { defineTool, adapt, type Permission, type ToolListener } from "./executor";
import fs from "fs";
import path from "path";
import { Type } from "typebox";
import {
  canSearchFile,
  isIgnoredDirName,
  isSensitiveFileName,
  resolveInsideRoot,
} from "@/lib/local-source";

function toolArgs(params: unknown): Record<string, unknown> {
  return params && typeof params === "object" ? params as Record<string, unknown> : {};
}

function textResult(text: string, details: Record<string, string | number | boolean> = {}) {
  return {
    content: [{ type: "text" as const, text }],
    details,
  };
}

function createLocalReadTools(root: string, filesRead: string[]): AgentTool[] {
  const readTool: AgentTool = {
    name: "read_file",
    label: "读取文件",
    description: "读取材料目录中的文本文件。offset 为起始行（从 1 开始），limit 为行数，最大 400。",
    parameters: Type.Object({
      path: Type.String({ description: "相对路径，例如 src/main.ts 或 book.txt" }),
      offset: Type.Optional(Type.Number({ description: "起始行，从 1 开始" })),
      limit: Type.Optional(Type.Number({ description: "读取行数，最大 400" })),
    }),
    async execute(_toolCallId, params, signal) {
      const args = toolArgs(params);
      const relativePath = String(args.path || "");
      const offset = Math.max(1, Number(args.offset) || 1);
      const limit = Math.min(400, Math.max(1, Number(args.limit) || 200));
      const fullPath = resolveInsideRoot(root, relativePath);
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        throw new Error(`文件不存在: ${relativePath}`);
      }
      if (isSensitiveFileName(path.basename(fullPath))) {
        throw new Error("不能读取敏感文件");
      }
      const stat = fs.statSync(fullPath);
      if (stat.size > 1_000_000) {
        throw new Error("文件过大，请用 grep 定位后再分段读取");
      }
      const raw = await fs.promises.readFile(fullPath, {encoding:"utf8",signal});
      const lines = raw.split(/\r?\n/);
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const numbered = slice.map((line, index) => `${offset + index}|${line}`).join("\n");
      const clipped = numbered.length > 20_000 ? numbered.slice(0, 20_000) + "\n…[truncated]" : numbered;
      const displayPath = path.relative(root, fullPath).replace(/\\/g, "/") || relativePath;
      filesRead.push(displayPath);
      return textResult(clipped || "(空文件)", {
        path: displayPath,
        start_line: offset,
        line_count: slice.length,
        total_lines: lines.length,
      });
    },
  };

  const listTool: AgentTool = {
    name: "list_dir",
    label: "列出目录",
    description: "列出材料目录中的一层文件和子目录。path 省略或为 . 时列出根目录。",
    parameters: Type.Object({
      path: Type.Optional(Type.String({ description: "相对目录，默认 ." })),
    }),
    async execute(_toolCallId, params) {
      const relativePath = String(toolArgs(params).path || ".");
      const fullPath = resolveInsideRoot(root, relativePath);
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isDirectory()) {
        throw new Error(`目录不存在: ${relativePath}`);
      }
      const entries = fs.readdirSync(fullPath, { withFileTypes: true })
        .filter((entry) => !isSensitiveFileName(entry.name))
        .filter((entry) => !(entry.isDirectory() && isIgnoredDirName(entry.name)))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, 200);
      const lines = entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
      const displayPath = path.relative(root, fullPath).replace(/\\/g, "/") || ".";
      return textResult(lines.join("\n") || "(空目录)", { path: displayPath, count: lines.length });
    },
  };

  const grepTool: AgentTool = {
    name: "grep",
    label: "搜索文本",
    description: "在材料目录中按字面量搜索文本（不区分大小写）。可指定子目录。",
    parameters: Type.Object({
      pattern: Type.String({ description: "要搜索的文字" }),
      path: Type.Optional(Type.String({ description: "相对目录，默认整个材料根目录" })),
    }),
    async execute(_toolCallId, params, signal) {
      const args = toolArgs(params);
      const pattern = String(args.pattern || "").trim();
      if (pattern.length < 2) throw new Error("搜索词至少 2 个字符");
      const relativePath = String(args.path || ".");
      const start = resolveInsideRoot(root, relativePath);
      if (!fs.existsSync(start)) throw new Error(`路径不存在: ${relativePath}`);
      const needle = pattern.toLowerCase();
      const matches: string[] = [];
      let scanned = 0;

      const visit = async (current: string): Promise<void> => {
        signal?.throwIfAborted();
        if (matches.length >= 40 || scanned >= 400) return;
        const stat = await fs.promises.lstat(current);
        if (stat.isDirectory()) {
          for (const entry of await fs.promises.readdir(current, { withFileTypes: true })) {
            if (matches.length >= 40 || scanned >= 400) return;
            if (entry.isDirectory()) {
              if (isIgnoredDirName(entry.name)) continue;
              await visit(path.join(current, entry.name));
            } else if (entry.isFile() && canSearchFile(entry.name)) {
              await visit(path.join(current, entry.name));
            }
          }
          return;
        }
        if (!stat.isFile() || stat.size > 200_000 || stat.size === 0) return;
        scanned += 1;
        const relative = path.relative(root, current).replace(/\\/g, "/");
        const content = await fs.promises.readFile(current, {encoding:"utf8",signal});
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (matches.length >= 40) return;
          if (lines[i].toLowerCase().includes(needle)) {
            matches.push(`${relative}:${i + 1}:${lines[i].slice(0, 240)}`);
          }
        }
      };

      await visit(start);
      return textResult(matches.join("\n") || "没有匹配", { matches: matches.length, scanned });
    },
  };

  return [listTool, readTool, grepTool];
}


export type Custom = { name: string; label: string; topic: string; timeout_s: number; attempts: number; scope: "personal" | "plan" };
export function customTools() {
  return getDb().prepare("SELECT * FROM custom_tool ORDER BY name").all() as Custom[];
}

function knowledgeTool(planId?: string, custom?: Custom) {
  return defineTool({
    name: custom?.name ?? "search_knowledge",
    label: custom?.label ?? "检索个人知识",
    description: custom ? "在" + (custom.scope === "plan" ? "本计划" : "所有计划") +
      "已确认卡片中检索，限定包含主题词「" + custom.topic + "」。" : "跨计划检索已确认的知识卡片，返回编号和内容。",
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 500 }) }),
    async execute(_, args) {
      const query = String(toolArgs(args).query).trim();
      if (!query) throw new Error("无关键词");
      const items = await search(query,"card",custom?.scope === "plan" ? planId : undefined, undefined, false, undefined, undefined, custom?.topic);
      return textResult(evidence(items) || "没有匹配", { count: items.length });
    }
  }, "knowledge.read", custom?.timeout_s ?? 30, custom?.attempts ?? 2);
}

export function registry(root = "", filesRead: string[] = [], planId?: string) {
  const definitions = [
    ...createLocalReadTools(root,filesRead).map(tool =>
      defineTool(tool, tool.name === "grep" ? "filesystem.search" : "filesystem.read")),
    knowledgeTool(planId),
    defineTool({
      name: "get_knowledge", label: "读取知识卡片", description: "根据编号读取一张已确认的个人知识卡片。",
      parameters: Type.Object({ id: Type.Integer({minimum: 1}) }),
      async execute(_,args) {
        const item = ragDb().prepare("SELECT * FROM rag_item WHERE kind='card' AND id=?").get(toolArgs(args).id) as Item | undefined;
        return textResult(item ? JSON.stringify(item) : "没有匹配", { count: item ? 1 : 0 });
      }
    }, "knowledge.read"),
    defineTool({
      name: "get_progress", label: "查看学习进度", description: "查看当前计划各阶段的标题和完成状态。",
      parameters: Type.Object({}),
      async execute() {
        const rows = getStagesByPlan(planId!).map(({title,status}) => ({title,status}));
        return textResult(JSON.stringify(rows), { count: rows.length });
      }
    }, "learning.read"),
    ...customTools().filter(tool => tool.name !== "write_file" && tool.name !== "read_reports").map(custom => knowledgeTool(planId, custom)),
  ];
  const catalog = new Map(definitions.map(tool => [tool.name,tool]));
  if (catalog.size !== definitions.length) throw new Error("工具名称重复");
  return catalog;
}

export function selection(value: unknown, local: boolean) {
  if (value === undefined) return defaultTools(local);
  const catalog = registry();
  if (!Array.isArray(value) || value.length > 32 ||
      !value.every(name => typeof name === "string" && catalog.has(name) && (local || !fileTools.includes(name)))) {
    throw new Error("规划工具无效，请重新选择");
  }
  return [...new Set<string>(value)];
}

export function agentTools(runId: string, root: string, files: string[], planId?: string, selected?: string[], agent = "planner", onTool?: ToolListener) {
  const names = selected ?? fileTools;
  const catalog = registry(root ? fs.realpathSync(root) : "",files,planId);
  const permissions = new Set<Permission>();
  if (root) { permissions.add("filesystem.read"); permissions.add("filesystem.search"); }
  if (planId) { permissions.add("knowledge.read"); permissions.add("learning.read"); }
  return [...catalog.values()].filter(tool => names.includes(tool.name) && permissions.has(tool.permission))
    .map(tool => adapt(tool, { runId, agent, onTool, planId, names, permissions,
      healthy: service => service === "source" ? !!root && fs.existsSync(root) :
        service === "sqlite" && !!getDb().prepare("SELECT 1").get() }));
}
