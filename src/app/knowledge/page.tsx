"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { readNdjsonResponse } from "@/lib/agent-stream";
import { RetrievalLog } from "@/components/retrieval-log";
import type { LogStep } from "@/lib/rag/request-log";
import type { Item } from "@/lib/rag/store";

type Health = {
  enabled: boolean; model: string; endpoint: string; embedding: string; synced: number; total: number;
  embedStatus?: string; milvusStatus?: string; recall?: string; passed?: boolean; checked?: string;
};
type Draft = { title: string; body: string };
type Link = { left_id: number; right_id: number };

async function request(body?: object) {
  const response = await fetch("/api/knowledge", body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

export default function Knowledge() {
  return <Suspense fallback={<p>正在加载知识库…</p>}><KnowledgeLibrary /></Suspense>;
}

function KnowledgeLibrary() {
  const router = useRouter();
  const params = useSearchParams();
  const stage = params.get("stage") || "";
  const plan = params.get("plan") || "";
  const [health, setHealth] = useState<Health>();
  const [checking, setChecking] = useState(false);
  const [steps, setSteps] = useState<LogStep[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [trace, setTrace] = useState<string[]>([]);
  async function diagnose() {
    setChecking(true);
    try {
      const report = await request({ action: "diagnose" });
      setHealth({ ...report, checked: new Date().toLocaleTimeString() });
    } catch {
      setHealth(previous => previous && { ...previous, checked: undefined, passed: false, embedStatus: "检测失败", milvusStatus: "检测失败", recall: "检测失败" });
    } finally { setChecking(false); }
  }
  const [mode, setMode] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [links, setLinks] = useState<Link[]>([]);
  const [cards, setCards] = useState<Draft[]>([]);
  const [reflection, setReflection] = useState("");
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState("");
  const [results, setResults] = useState<Item[] | null>(null);
  const [materials, setMaterials] = useState(false);
  const [busy, setBusy] = useState(false);
  function display(data: { items: Item[]; links: Link[]; mode: string; health: Health }) {
    setHealth(data.health);
    setSteps([]);
    setTrace([]);
    setItems(data.items);
    setLinks(data.links);
    setMode(data.mode);
  }
  useEffect(() => {
    request().then(data => {
      display(data);
      setCards(stage ? JSON.parse(localStorage.getItem("knowledge:" + stage) || "[]") : []);
    }).catch(() => toast.error("加载知识失败"));
  }, [stage]);

  function change(next: Draft[]) {
    setCards(next);
    localStorage.setItem("knowledge:" + stage, JSON.stringify(next));
  }
  async function run(task: () => Promise<void>) {
    setBusy(true);
    try { await task(); } catch (error) { toast.error((error as Error).message); }
    finally { setBusy(false); }
  }
  function lookup(action: "search" | "ask") {
    if (busy || !query.trim()) return;
    return run(async () => {
      const start = performance.now();
      setTrace([]);
      setAnswer("");
      setResults([]);
      setSteps([{ title: "POST /api/knowledge", detail: new Date().toLocaleTimeString() + " · " + query, state: "开始", ms: 0 }]);
      let failed = false;
      try {
        const response = await fetch("/api/knowledge", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, query, plan: materials ? plan : "", stream: true }),
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const data = await readNdjsonResponse(response, () => {}, event => {
          if (event.type !== "rag-step") return;
          const entry = event.entry as LogStep;
          if (entry.state === "失败") failed = true;
          setSteps(previous => [...previous, entry]);
        });
        setResults(data.items as Item[]);
        setTrace(data.trace as string[]);
        setAnswer(String(data.answer || ""));
      } catch (error) {
        if (!failed) setSteps(previous => [...previous, { title: "连接中断", detail: "未收到完整响应", state: "失败", ms: Math.round(performance.now() - start) }]);
        setExpanded(true);
        throw error;
      }
    });
  }
  const back = () => router.push(plan ? "/plan/" + plan : "/");
  return <main className="h-screen overflow-y-auto">
    <div className="max-w-3xl mx-auto p-6 md:p-10 space-y-7">
      <header className="flex items-center justify-between">
        <div><h1 className="text-2xl font-bold">个人知识库</h1>
          <p className="text-xs text-muted-foreground mt-2">{items.length} 张已确认卡片 · {links.length} 条关联 · {mode}</p>
        </div>
        <Button variant="outline" onClick={back}>{stage ? "暂时跳过 / 返回计划" : "返回"}</Button>
      </header>
      {health && <section className="rounded-xl border bg-muted/30 p-4 space-y-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">向量检索 · {health.enabled ? "开关已开启" : "已关闭，当前仅 BM25"}</h2>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => router.push("/settings#rag")}>配置服务</Button>
            <Button size="sm" variant="outline" disabled={checking || busy} onClick={diagnose}>{checking ? "检测中…" : "检测服务"}</Button>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            ["Embedding · " + health.model, health.embedding, health.embedStatus],
            ["Milvus", health.endpoint, health.milvusStatus],
            ["个人库向量试搜", "本地同步记录 " + health.synced + " / " + health.total, health.recall],
          ].map(([label, detail, status]) => <div key={label} className="rounded-lg border p-3 break-all space-y-1">
            <p className="font-medium">{label}</p>
            <p className="text-xs text-muted-foreground">{detail}</p>
            <p className={status?.match(/^(成功|生成成功|可连接)/) ? "text-emerald-500" : status ? "text-amber-500" : "text-muted-foreground"}>
              {checking ? "检测中…" : status || "未检测"}
            </p>
          </div>)}
        </div>
        <p role="status" className="text-xs text-muted-foreground">
          {health.checked && "上次检测 " + health.checked + " · "}
          手动检测仅发送固定样例，检查模型、集合和已有向量，不写入数据，也不会开启检索。
        </p>
      </section>}
      {stage && <section className="rounded-2xl bg-muted/40 border p-5 space-y-4">
        <h2 className="text-lg font-semibold">沉淀本阶段知识</h2>
        <p className="text-sm text-muted-foreground">草稿自动保存在本机，不参与检索。仅确认后入库。配置向量服务时会发送确认内容。</p>
        <Textarea value={reflection} placeholder="深度沉淀：先用自己的话复述，我会结合对话与笔记辨析误区。" onChange={event => setReflection(event.target.value)} />
        <div className="flex flex-wrap gap-2">
          {[false, true].map(deep => <Button key={String(deep)} disabled={busy || (deep && !reflection.trim())}
            onClick={() => run(async () => {
              const data = await request({ action: "draft", stage, reflection: deep ? reflection : "" });
              change([...cards, ...data.cards]);
            })}>{deep ? "深度沉淀" : "快速提炼"}</Button>)}
          <Button variant="outline" disabled={busy} onClick={() => change([...cards, { title: "", body: "" }])}>手动写卡片</Button>
        </div>
        {cards.map((card, index) => <Editor key={index} card={card} busy={busy}
          update={next => change(cards.map((entry, position) => position === index ? next : entry))}
          remove={() => change(cards.filter((_, position) => position !== index))}
          save={(target, merge) => run(async () => {
            await request({ ...card, action: "confirm", confirmed: true, stage, target, merge });
            change(cards.filter((_, position) => position !== index));
            setResults(null);
            setAnswer("");
            display(await request());
            toast.success("已沉淀");
          })} />)}
        <Button variant="outline" onClick={back}>保存草稿并返回计划</Button>
      </section>}
      <section className="space-y-3">
        <label htmlFor="knowledge-query" className="block font-medium">检索所有学习计划中已确认的知识</label>
        <form role="search" className="flex gap-2" onSubmit={event => { event.preventDefault(); lookup("search"); }}>
          <Input id="knowledge-query" type="search" autoFocus={!stage} placeholder="输入关键词，按回车检索" value={query} onChange={event => setQuery(event.target.value)} />
          <Button type="submit" disabled={busy || !query.trim()}>检索</Button>
        </form>
        {plan && <label className="text-xs"><input type="checkbox" checked={materials} onChange={event => setMaterials(event.target.checked)} /> 问答同时参考当前计划已开启的资料库</label>}
        <div className="flex gap-2">
          <Button variant="outline" disabled={busy || !query.trim()} onClick={() => lookup("ask")}>基于知识回答</Button>
          <Button variant="ghost" disabled={busy} onClick={() => { setQuery(""); setResults(null); setAnswer(""); setTrace([]); setSteps([]); }}>全部卡片</Button>
        </div>
        {busy && !steps.length && <p role="status">处理中…</p>}
        {steps.length > 0 && <>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
            <div role="status" className="text-muted-foreground">
              {trace.length ? trace.map(line => <p key={line}>本次召回 · {line}</p>) :
                steps.at(-1)?.state === "失败" ? "请求失败" : "处理中…"}
            </div>
            <button type="button" aria-expanded={expanded} aria-controls="request-log"
              className="rounded-md border border-blue-400/30 bg-blue-500/10 px-3 py-1.5 text-blue-400 hover:bg-blue-500/20"
              onClick={() => setExpanded(!expanded)}>
              请求日志 · 检索调试 {steps.at(-1)?.title === "请求总计" && " · " + steps.at(-1)?.ms + " ms"} {expanded ? "▴" : "▾"}
            </button>
          </div>
          {expanded && <RetrievalLog steps={steps} />}
        </>}
        {answer && <p className="whitespace-pre-wrap border-l-2 pl-4 text-sm">{answer}</p>}
      </section>
      {(results ?? items).map(item => {
        const related = links.filter(link => [link.left_id, link.right_id].includes(item.id))
          .map(link => items.find(other => other.id === (link.left_id === item.id ? link.right_id : link.left_id)));
        return <article className="rounded-xl border p-5 space-y-2" key={item.id}>
          <h3 className="font-semibold">[{item.id}] {item.title}</h3>
          <p className="text-xs text-muted-foreground">{item.source}</p>
          <p className="text-sm whitespace-pre-wrap break-words">{item.body}</p>
          {related.map(other => other && <button className="text-xs underline mr-3" key={other.id} onClick={() => setResults([other])}>关联 · {other.title}</button>)}
        </article>;
      })}
      {!items.length && !results && <p className="text-muted-foreground">还没有已确认的知识。完成阶段后，从计划页选择「沉淀知识」。</p>}
    </div>
  </main>;
}

function Editor({ card, busy, update, remove, save }: {
  card: Draft; busy: boolean; update: (next: Draft) => void; remove: () => void; save: (target?: number, merge?: boolean) => void;
}) {
  const [matches, setMatches] = useState<Item[]>([]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setMatches([]);
      if (card.title.trim()) request({ action: "search", query: card.title }).then(data => {
        if (active) setMatches(data.items);
      }).catch(() => toast.error("查重未完成"));
    }, 450);
    return () => { active = false; clearTimeout(timer); };
  }, [card.title]);
  return <fieldset disabled={busy} className="rounded-xl border p-4 space-y-3 bg-background">
    <Input value={card.title} maxLength={180} placeholder="知识点名称" onChange={event => {
      setMatches([]);
      update({ ...card, title: event.target.value });
    }} />
    <Textarea value={card.body} maxLength={12000} className="min-h-36" placeholder="原理、理解和易错点" onChange={event => update({ ...card, body: event.target.value })} />
    {matches.map(match => <details key={match.id} className="text-sm">
      <summary className="cursor-pointer">相关知识 · {match.title} · {match.source}</summary>
      <p className="my-2 whitespace-pre-wrap">{match.body}</p>
      <Button size="sm" variant="outline" onClick={() => save(match.id)}>确认新建并关联</Button>
      <Button size="sm" variant="ghost" onClick={() => save(match.id, true)}>确认追加到此卡</Button>
    </details>)}
    <Button size="sm" onClick={() => save()}>确认新建</Button>
    <Button size="sm" variant="ghost" onClick={remove}>丢弃草稿</Button>
  </fieldset>;
}
