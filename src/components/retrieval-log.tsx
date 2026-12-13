import type { LogStep } from "@/lib/rag/request-log";

function Entry({ entry }: { entry: LogStep }) {
  const warning = entry.state === "失败" || entry.state === "回退";
  return <div className="min-w-0 space-y-2 py-3">
    <div className="flex items-center gap-2 flex-wrap">
      <span className="font-medium">{entry.title}</span>
      <span className={warning ? "text-amber-500" : "text-muted-foreground"}>{entry.state}</span>
      {entry.state !== "开始" && <span className="ml-auto tabular-nums text-muted-foreground">{entry.ms} ms</span>}
    </div>
    <p className="break-all text-muted-foreground leading-relaxed">{entry.detail}</p>
    {entry.payload && <details>
      <summary className="cursor-pointer text-teal-500">请求体 · JSON</summary>
      <pre className="mt-2 whitespace-pre-wrap break-all rounded-lg bg-background p-3">{JSON.stringify(entry.payload, null, 2)}</pre>
    </details>}
    {entry.vector && <details>
      <summary className="cursor-pointer text-teal-500">完整向量 · {entry.vector.length} 维</summary>
      <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-background p-3">{JSON.stringify(entry.vector)}</pre>
    </details>}
    {!!entry.rows?.length && <div className="rounded-lg border bg-background/70 divide-y max-h-52 overflow-auto">
      {entry.rows.map((row, index) => {
        const [id, ...values] = row.split(" · ");
        return <div key={index} className="flex items-baseline gap-2 px-2.5 py-2 font-mono text-[11px]">
          {id.startsWith("#") && <span className="text-muted-foreground w-5 shrink-0">{String(index + 1).padStart(2, "0")}</span>}
          <span className="break-all">{id}</span>
          <span className={"ml-auto break-all text-right " + (row.includes("过滤：") || row.includes("截断") ? "text-amber-500" : "")}>
            {values.join(" · ")}
          </span>
        </div>;
      })}
    </div>}
  </div>;
}

export function RetrievalLog({ steps }: { steps: LogStep[] }) {
  const scopes = [...new Set(steps.map(entry => entry.scope).filter(Boolean))];
  return <section id="request-log" className="rounded-2xl border bg-muted/20 p-4 space-y-4 text-xs">
    <header className="flex flex-wrap items-center gap-2 border-b pb-3">
      <span className="font-mono text-muted-foreground">{steps[0]?.title}</span>
      <span className="break-all">{steps[0]?.detail}</span>
      <span className="ml-auto text-muted-foreground">本次请求</span>
    </header>
    {steps[1]?.state === "开始" && <p className="break-words text-sm font-medium">{steps[1].title} · {steps[1].detail}</p>}
    {scopes.map(scope => {
      const entries = steps.filter(entry => entry.scope === scope);
      return <div key={scope} className="space-y-3">
        <h3 className="font-semibold">{scope}</h3>
        <div className="grid sm:grid-cols-2 gap-3">
          {(["bm25", "vector"] as const).map(channel => {
            const lexical = channel === "bm25";
            const events = entries.filter(entry => entry.channel === channel);
            return <section key={channel} className={"min-w-0 rounded-xl border px-3 " +
              (lexical ? "bg-blue-500/5 border-blue-500/25" : "bg-teal-500/5 border-teal-500/25")}>
              <div className={"flex items-center justify-between border-b py-3 font-semibold " + (lexical ? "text-blue-500" : "text-teal-500")}>
                {lexical ? "关键词检索 · BM25" : "向量检索 · Milvus"}
                <span className="text-[11px] tabular-nums">{events.reduce((sum, entry) => entry.state === "开始" ? sum : sum + entry.ms, 0).toFixed(2)} ms</span>
              </div>
              <div className="divide-y">{events.map((entry, index) => <Entry key={index} entry={entry} />)}</div>
            </section>;
          })}
        </div>
        <section className="rounded-xl border px-3 divide-y bg-background/40">
          <h4 className="py-3 font-semibold text-violet-500">融合与精排</h4>
          {entries.filter(entry => entry.channel === "fusion").map((entry, index) => <Entry key={index} entry={entry} />)}
        </section>
      </div>;
    })}
    <footer className="divide-y">
      {steps.slice(1).filter((entry, index) => !entry.scope && (index !== 0 || entry.state !== "开始"))
        .map((entry, index) => <Entry key={index} entry={entry} />)}
    </footer>
  </section>;
}
