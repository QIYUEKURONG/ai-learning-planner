import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { getPlan } from "@/db/queries";
import { isIgnoredDirName, readableSourceRoot, resolveInsideRoot, canSearchFile } from "@/lib/local-source";
import { splitText, splitFunctions } from "./chunks";
import { backgroundSync, insertItem, ragDb, settings } from "./store";

export function configure(plan: string, enabled: boolean, size?: number, overlap?: number) {
  const record = getPlan(plan);
  if (!record || !["book", "code"].includes(record.source_type)) throw new Error("计划没有本地资料");
  const book = record.source_type === "book";
  const window = size ?? (book ? 800 : 600);
  const shared = overlap ?? (book ? 120 : 100);
  if (!Number.isInteger(window) || !Number.isInteger(shared) || window < 16 || window > 4096 ||
    shared < 0 || shared >= window) throw new Error("窗口 16–4096，重叠量须小于窗口");
  const generation = randomUUID();
  ragDb().prepare("INSERT OR REPLACE INTO rag_setting(plan,enabled,status,generation,size,overlap) VALUES(?,?,?,?,?,?)")
    .run(plan, Number(enabled), enabled ? "正在扫描" : "已关闭", generation, window, shared);
  return async () => {
    if (!enabled) return;
    const db = ragDb();
    const active = () => settings(plan)?.generation === generation;
    const status = (message: string) => db.prepare("UPDATE rag_setting SET status=? WHERE plan=? AND generation=?").run(message, plan, generation);
    try {
      const root = readableSourceRoot(record);
      if (!root) throw new Error("资料目录不存在");
      const seen = new Set<string>();
      let skipped = 0;
      async function walk(dir: string) {
        for (const entry of await readdir(resolveInsideRoot(root!, dir), { withFileTypes: true })) {
          if (!active()) return;
          const name = entry.name;
          const file = dir ? dir + "/" + name : name;
          if (entry.isSymbolicLink() || name.startsWith(".") || (book && file !== "book.txt")) continue;
          if (entry.isDirectory()) {
            if (!isIgnoredDirName(name)) await walk(file);
            continue;
          }
          if (!entry.isFile() || !canSearchFile(name)) continue;
          const path = resolveInsideRoot(root!, file);
          if ((await stat(path)).size > (book ? 32 : 2) * 1024 * 1024) { skipped++; continue; }
          const content = await readFile(path, "utf8");
          if (!active()) return;
          const docs = /\.(md|markdown|txt)$/i.test(name);
          if (!docs && !/\.(js|jsx|ts|tsx|java|go|c|py)$/i.test(name)) { skipped++; continue; }
          const parts = docs ? splitText(content, book ? "book" : "document", window, shared)
            .map((text, index) => ({ text, source: file + " · 段 " + (index + 1) })) :
            splitFunctions(file, content).map(chunk => ({ text: chunk.text, source: file + ":" + chunk.startLine + "-" + chunk.endLine }));
          for (const [index, part] of parts.entries()) {
            if (index % 30 === 0) {
              await new Promise<void>(resolve => setImmediate(resolve));
              if (!active()) return;
              status("索引中 · " + seen.size + " 块");
            }
            const digest = createHash("sha256").update(JSON.stringify([plan, part.source, part.text])).digest("hex");
            seen.add(digest);
            if (!db.prepare("SELECT 1 FROM rag_item WHERE digest=?").get(digest)) {
              db.transaction(() => insertItem({ kind: "material", plan, stage: "", title: name, body: part.text, source: part.source }, digest))();
            }
          }
        }
      }
      await walk("");
      if (!active()) return;
      db.prepare("DELETE FROM rag_item WHERE kind='material' AND plan=? AND digest NOT IN (SELECT value FROM json_each(?))")
        .run(plan, JSON.stringify([...seen]));
      status("本地索引 " + seen.size + " 块 · 跳过 " + skipped + " 个文件");
      await backgroundSync("material", plan);
    } catch (error) {
      status("索引失败：" + (error as Error).message);
    }
  };
}
