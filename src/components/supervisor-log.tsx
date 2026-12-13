import type { ToolEvent } from "@/lib/tools/executor";

function isFailureRecord(entry: ToolEvent) {
  return entry.agent === "dispatcher" && entry.tool === "write_file" && entry.file !== "00-task.json" && !!entry.file;
}

export function SupervisorLog({ entries, running = false }: { entries?: ToolEvent[]; running?: boolean }) {
  if (!entries || (!running && !entries.length)) return null;
  const writes = entries.filter(entry => entry.tool === "write_file" && entry.status === "OK");
  const reports = writes.filter(entry => entry.agent.startsWith("observer:")).length;
  const failures = writes.filter(isFailureRecord).length;
  const concluded = writes.some(entry => entry.agent === "supervisor");
  const failed = entries.filter(entry => entry.status !== "OK").length;
  return (
    <details className="mt-2 rounded-xl border border-border/60 bg-background/50 text-xs">
      <summary className="cursor-pointer select-none px-3 py-2.5 marker:text-muted-foreground">
        <span className="font-medium">监督工具日志</span>
        {running && <span className="ml-2 text-primary">检查中</span>}
        <span className="ml-2 text-muted-foreground">{entries.length} 次调用 · 观察报告 {reports} 份</span>
        {!running && <span className={concluded ? "ml-2 text-muted-foreground" : "ml-2 text-destructive"}>{concluded ? "已汇总" : "未完成汇总"}</span>}
        {!!failures && <span className="ml-2 text-destructive">失败记录 {failures} 份</span>}
        {!!failed && <span className="ml-2 text-destructive">工具失败 {failed} 次</span>}
      </summary>
      <ol className="max-h-72 overflow-auto border-t divide-y divide-border/50">
        {!entries.length && <li className="p-3 text-muted-foreground">等待工具返回…</li>}
        {entries.map((entry, index) => (
          <li key={index} className="px-3 py-2.5 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <time className="tabular-nums text-muted-foreground">{new Date(entry.time).toLocaleTimeString("zh-CN", { hour12: false })}</time>
              <span title={entry.agent} className="font-medium break-all">{entry.label}</span>
              <span className="ml-auto tabular-nums text-muted-foreground">{entry.durationMs} ms</span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <code className="rounded bg-primary/10 px-1.5 py-0.5 text-primary">{entry.tool}</code>
              {entry.file && <code className="break-all">{entry.file}</code>}
              {entry.status === "OK" && isFailureRecord(entry)
                ? <span className="ml-auto text-destructive">已保存失败记录</span>
                : entry.status === "OK"
                ? <span className="ml-auto text-emerald-700 dark:text-emerald-400">{entry.tool === "write_file" ? "已写入" : "成功"}</span>
                : <span className="ml-auto text-destructive">失败 · {entry.status}</span>}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}
