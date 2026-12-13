"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { VectorConfig, RankConfig } from "@/lib/rag/config";

type State = { config: VectorConfig; rank: RankConfig; hasRankKey: boolean; hasKey: boolean; hasToken: boolean; total: number; synced: number };
const local = "http://127.0.0.1:11434/v1/embeddings";

export function RagSettings() {
  const [saved, setSaved] = useState<State>();
  const [draft, setDraft] = useState<VectorConfig>();
  const [rank, setRank] = useState<RankConfig>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    fetch("/api/rag-settings").then(response => response.json()).then(data => {
      setSaved(data);
      setDraft(data.config);
      setRank(data.rank);
    }).catch(() => setMessage("无法读取知识库设置"));
  }, []);
  if (!saved || !draft || !rank) return <p>{message || "正在加载知识库设置…"}</p>;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved.config);
  const update = (changes: Partial<VectorConfig>) => {
    setDraft({ ...draft, ...changes });
    setMessage("");
  };
  async function run(action: string) {
    if (action === "rebuild" && !confirm("将向已保存的服务发送全部确认卡片与已开启的资料片段。远端可能收费，继续？")) return;
    setBusy(true);
    setMessage(action === "rebuild" ? "正在重建，请勿关闭页面…" : "处理中…");
    try {
      const response = await fetch("/api/rag-settings", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, config: action.endsWith("Rank") ? rank : draft }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (data.config) {
        setSaved(data);
        if (action === "saveRank") setRank(data.rank);
        else setDraft(data.config);
      }
      setMessage(data.message || (action === "saveRank" ? "精排设置已保存，立即生效。" :
        action === "save" ? "设置已保存。切换模型后请重建向量。" : "重建结束，请核对同步数量。"));
    } catch (error) {
      setMessage((error as Error).message);
    } finally { setBusy(false); }
  }
  return <Card id="rag">
    <CardHeader>
      <CardTitle>知识库 · 混合检索</CardTitle>
      <CardDescription>已保存：{saved.config.enabled ? "向量 + BM25" : "仅 BM25"} · 当前配置已同步 {saved.synced} / {saved.total} 条</CardDescription>
    </CardHeader>
    <CardContent>
      <fieldset disabled={busy} className="space-y-4 text-sm">
        <div className="flex gap-2 flex-wrap">
          <Button variant={!draft.enabled ? "default" : "outline"} onClick={() => update({enabled:false})}>仅 BM25</Button>
          <Button variant={draft.enabled && draft.embedding === local ? "default" : "outline"}
            onClick={() => update({enabled:true, embedding:local, model:"qwen3-embedding:0.6b", key:""})}>本地 Ollama</Button>
          <Button variant={draft.enabled && draft.embedding !== local ? "default" : "outline"}
            onClick={() => update({enabled:true, embedding:draft.embedding === local ? "https://api.openai.com/v1/embeddings" : draft.embedding,
              model:draft.embedding === local ? "text-embedding-3-small" : draft.model, key:""})}>远端 / 自定义</Button>
        </div>
        <div className="rounded-xl border p-4 space-y-3">
          <p className="font-medium">检索数量 · Top K</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(["bm25K","vectorK","fusionK","finalK"] as const).map(field => <label key={field} className="space-y-1.5 text-xs">
              <span>{{bm25K:"BM25 召回",vectorK:"向量召回",fusionK:"融合候选",finalK:"每库返回"}[field]}</span>
              <Input type="number" min={1} max={field === "finalK" ? 20 : 100} value={draft[field] || ""}
                onChange={event => update({[field]: Number(event.target.value)})} />
            </label>)}
          </div>
          <p className="text-xs text-muted-foreground">前三项 1–100，每库返回 1–20 且不能超过融合候选数。过滤后允许不足 K 条。</p>
        </div>
        {draft.enabled && <>
          <label className="block space-y-2">
            <span className="flex justify-between">最低向量相似度（COSINE）<strong className="font-mono">{draft.minSimilarity.toFixed(2)}</strong></span>
            <input type="range" min="-1" max="1" step="0.01" value={draft.minSimilarity} className="w-full accent-blue-500"
              onChange={event => update({ minSimilarity: Number(event.target.value) })} />
            <span className="block text-xs text-muted-foreground">默认 0.30，越高越严格。设为 -1 保留全部有效向量候选。只过滤向量通道，保存后生效，无需重建。</span>
          </label>
          {draft.embedding === local && <p>需先启动 Ollama 并下载模型：<code>ollama pull qwen3-embedding:0.6b</code></p>}
          {(["embedding","model","key","endpoint","token"] as const).map(field => {
            const secret = field === "key" || field === "token";
            const exists = field === "key" ? saved.hasKey && draft.embedding === saved.config.embedding :
              field === "token" && saved.hasToken && draft.endpoint === saved.config.endpoint;
            return <label key={field} className="block space-y-1">
              <span>{{embedding:"Embedding 完整接口",model:"模型名称",key:"Embedding API Key",endpoint:"Milvus 服务根地址",token:"Milvus Token"}[field]}</span>
              <Input type={secret ? "password" : "text"} autoComplete="off" value={draft[field]}
                placeholder={exists ? "已保存，留空保留" : secret ? "可选" : ""}
                onChange={event => update({[field]:event.target.value, ...(field === "embedding" ? {key:""} : field === "endpoint" ? {token:""} : {})})} />
            </label>;
          })}
          <p className="text-xs text-muted-foreground">测试只用固定样例。启用后，查询和待同步内容会发送至配置的服务，远端可能收费。密钥保存在本机 SQLite，未加密。教学模型与精排服务独立配置。</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => run("embed")}>测试 Embedding</Button>
            <Button variant="outline" onClick={() => run("milvus")}>测试 Milvus</Button>
          </div>
        </>}
        <div className="flex gap-2">
          <Button onClick={() => run("save")}>保存知识库设置</Button>
          {draft.enabled && <Button variant="outline" disabled={dirty} onClick={() => run("rebuild")}>重建向量索引</Button>}
        </div>
        <div className="border-t pt-4 space-y-3">
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" role="switch" checked={rank.enabled}
              onChange={event => { setRank({ ...rank, enabled: event.target.checked }); setMessage(""); }} />
            Rerank 精排 · 已保存：{saved.rank.enabled ? "开启" : "关闭"}
          </label>
          <p className="text-xs text-muted-foreground">支持本机 HTTP 或远端 HTTPS 精排接口。开启后发送问题和候选片段，关闭后保留连接信息。</p>
          {rank.enabled && <>
            <div className="space-y-2 rounded-xl border p-3">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={rank.minScore !== null}
                  onChange={event => setRank({ ...rank, minScore: event.target.checked ? 0.5 : null })} />
                按精排分数过滤
              </label>
              {rank.minScore !== null ? <>
                <label className="flex items-center gap-3">最低分数
                  <Input type="number" step="any" className="w-28" value={Number.isFinite(rank.minScore) ? rank.minScore : ""}
                    onChange={event => setRank({ ...rank, minScore: event.target.valueAsNumber })} />
                </label>
                <p className="text-xs text-muted-foreground">使用模型原始分数，0.5 仅为起点。低于阈值或缺分的候选会被移除；接口失败时停止本次检索，不绕过过滤。</p>
              </> : <p className="text-xs text-muted-foreground">仅调整排序；接口失败时保留融合顺序。</p>}
            </div>
            {(["url", "model", "key"] as const).map(field => <label className="block space-y-1" key={field}>
              <span>{{url:"Rerank 完整接口地址", model:"精排模型名称", key:"API Key（可选，本机明文保存）"}[field]}</span>
              <Input type={field === "key" ? "password" : "text"} autoComplete="off" value={rank[field]}
                placeholder={field === "url" ? "https://…/v1/rerank" : field === "key" && saved.hasRankKey && saved.rank.url === rank.url ? "已保存，留空保留" : ""}
                onChange={event => {
                  setRank({ ...rank, [field]: event.target.value, ...(field === "url" ? { key: "" } : {}) });
                  setMessage("");
                }} />
            </label>)}
            <p className="text-xs text-muted-foreground">接口需接受 query、documents、model、top_n，并返回 results[].index。测试只发送固定样例。</p>
          </>}
          <div className="flex gap-2">
            {rank.enabled && <Button variant="outline" disabled={rank.minScore !== null && !Number.isFinite(rank.minScore)} onClick={() => run("testRank")}>测试精排连接</Button>}
            <Button disabled={rank.enabled && rank.minScore !== null && !Number.isFinite(rank.minScore)} onClick={() => run("saveRank")}>保存精排设置</Button>
          </div>
        </div>
        <p role="status">{message}</p>
      </fieldset>
    </CardContent>
  </Card>;
}
