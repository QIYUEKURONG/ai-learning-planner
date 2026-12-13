"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fileTools } from "@/lib/tool-defaults";

type Tool = {
  name:string; label:string; description:string; permission:string; version:string; risk:string;
  execution_mode:string; timeout_s:number; retry:{attempts:number}; custom:boolean;
};
type Log = {id:number; name:string; agent:string; status:string; duration_ms:number; attempts:number; created_at:string};
type Catalog = {tools:Tool[]; logs:Log[]};
type Props = {local?:boolean; names?:string[]; change?:(names:string[])=>void};

export function ToolPanel({local=true,names,change}:Props) {
  const [data,setData] = useState<Catalog>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [refresh,setRefresh] = useState(0);
  const [adding,setAdding] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    fetch("/api/tools",{signal:controller.signal}).then(async response=>{
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!controller.signal.aborted) { setData(result); setError(""); }
    }).catch(()=>{ if(!controller.signal.aborted) setError("工具加载失败，请刷新"); });
    return ()=>controller.abort();
  },[refresh]);

  async function create(form:HTMLFormElement) {
    const fields = Object.fromEntries(new FormData(form));
    setBusy(true);
    try {
      const response = await fetch("/api/tools",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...fields,attempts:Number(fields.attempts),timeout_s:Number(fields.timeout_s)})});
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      if (names && names.length<32) change?.([...names,result.name]);
      setAdding(false);
      setRefresh(value=>value+1);
    } catch(reason) { setError(reason instanceof Error ? reason.message : "新增失败"); }
    finally { setBusy(false); }
  }
  return <section className="space-y-4 text-sm">
    <div className="flex items-center justify-between gap-2 flex-wrap">
      <h2 className="font-semibold text-base">{names ? "教学 Agent · 已选 " + names.length : "可用工具 · " + (data?.tools.length ?? "…")}</h2>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={()=>setRefresh(value=>value+1)}>刷新</Button>
        <Button type="button" size="sm" variant="outline" onClick={()=>setAdding(!adding)}>{adding?"取消新增":"＋ 新增工具"}</Button>
      </div>
    </div>
    {names && <p className="text-xs text-muted-foreground leading-5">仅影响本计划的教学对话。未选工具仍使用 Agent。导入资料与生成大纲独立运行。勾选个人知识检索也会开启旧知识自动关联。</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {adding && <form onSubmit={event=>{event.preventDefault();void create(event.currentTarget);}} className="rounded-xl border bg-muted/25 p-4 grid sm:grid-cols-2 gap-3">
      <h3 className="sm:col-span-2 font-medium">新增专题检索工具 · 仅查已确认卡片</h3>
      <label>显示名称<Input required name="label" maxLength={40} placeholder="Redis 笔记"/></label>
      <label>调用标识<Input required name="name" pattern="[a-z][a-z0-9_]{1,39}" placeholder="redis_notes"/></label>
      <label>候选标题或正文必须包含<Input name="topic" required maxLength={60} placeholder="Redis"/></label>
      <label>检索范围<select name="scope" className="block w-full bg-background border rounded-lg p-2"><option value="plan">当前计划</option><option value="personal">所有计划</option></select></label>
      <label>超时（秒）<Input type="number" name="timeout_s" required min={1} max={90} defaultValue={30}/></label>
      <label>最大尝试次数（含首次）<Input type="number" name="attempts" required min={1} max={3} defaultValue={2}/></label>
      <p className="text-xs text-muted-foreground">继承知识库只读权限和模型配置。仅瞬时错误重试，不记录查询正文。</p>
      <Button disabled={busy} type="submit">加入工具集</Button>
    </form>}
    <div className="grid sm:grid-cols-2 gap-3">
      {data?.tools.filter(tool=>local || !fileTools.includes(tool.name)).map(tool=>{
        const checked=names?.includes(tool.name);
        return <article key={tool.name} className={"min-w-0 rounded-xl border p-4 space-y-2 "+(checked?"border-primary/60 bg-primary/5":"bg-card/40")}>
          <label className={"flex items-center gap-2 font-medium "+(names?"cursor-pointer":"")}>
            {names && <input type="checkbox" className="accent-blue-500" checked={checked} disabled={!checked && names.length>=32}
              onChange={()=>change?.(checked?names.filter(name=>name!==tool.name):[...names,tool.name])}/>}
            <span className="break-all">{tool.label}</span>
            <span className="ml-auto text-xs text-muted-foreground shrink-0">{tool.custom?"自定义":"内置"}</span>
          </label>
          <code className="text-xs text-primary break-all">{tool.name}</code>
          <p className="text-xs leading-5 text-muted-foreground">{tool.description}</p>
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">{tool.permission} · {tool.timeout_s}s · {tool.execution_mode==="parallel"?"并行":"串行"}</summary>
            <pre className="mt-2 whitespace-pre-wrap break-all max-h-60 overflow-auto">{JSON.stringify(tool,null,2)}</pre>
          </details>
        </article>;
      })}
    </div>
    {!names && <div className="space-y-2">
      <h2 className="font-semibold pt-4">监督专属工具</h2>
      <div className="grid sm:grid-cols-2 gap-3">
        <article className="rounded-xl border p-4 space-y-2">
          <code className="text-xs text-primary">write_file · reports.write</code>
          <p className="text-xs leading-5 text-muted-foreground">调度器保存任务与失败记录，观察 Agent 提交各自的报告，主监督官提交结论。每个文件只能写入一次，路径由系统指定。</p>
        </article>
        <article className="rounded-xl border p-4 space-y-2">
          <code className="text-xs text-primary">read_reports · reports.read</code>
          <p className="text-xs leading-5 text-muted-foreground">仅主监督官可读取本轮观察报告。读取成功后才能提交结论。</p>
        </article>
      </div>
      <h2 className="font-semibold pt-4">最近调用 · 最多 30 条</h2>
      {data && !data.logs.length && <p className="text-muted-foreground">暂无调用记录</p>}
      {data?.logs.map(log=><details key={log.id} className="border-b py-2 text-xs">
        <summary className="cursor-pointer">{new Date(log.created_at.replace(" ","T")+"Z").toLocaleString()} · {log.agent} / {log.name} · {log.status} · {log.duration_ms} ms · {log.attempts} 次</summary>
        <pre className="whitespace-pre-wrap break-all">{JSON.stringify(log,null,2)}</pre>
      </details>)}
    </div>}
  </section>;
}
