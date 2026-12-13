"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { findPiProfile, normalizePiBaseUrl, type PiModelProfile } from "@/lib/pi-settings";

const purposeLabel = (purpose: string) => ({ compaction: "压缩", agent: "Agent", supervisor: "主监督官", observer: "观察 Agent" }[purpose] || purpose);

type UsageReport = {
  totals: { purpose: string; calls: number; known_usd: number; unknown_calls: number }[];
  recent: { purpose: string; provider: string; model: string; usage_json: string; estimated_usd: number | null; created_at: string }[];
};

export function PiSettings(props: {
  enabled: boolean;
  profiles: PiModelProfile[];
  provider: string;
  model: string;
  baseUrl: string;
  onChange: (patch: { pi_compaction_enabled?: boolean; pi_model_profiles?: PiModelProfile[] }) => void;
}) {
  const [report, setReport] = useState<UsageReport | null>(null);
  const refresh = () => fetch("/api/pi-usage").then((r) => {
    if (!r.ok) throw new Error("无法读取用量");
    return r.json();
  }).then(setReport).catch(() => setReport(null));
  useEffect(() => { void refresh(); }, []);
  const profile = findPiProfile(props.profiles, props.provider, props.model, props.baseUrl);
  const current: PiModelProfile = profile ?? {
    provider: props.provider, model: props.model, baseUrl: normalizePiBaseUrl(props.baseUrl),
    contextWindow: 128000, maxTokens: 16384,
    input: null, output: null, cacheRead: null, cacheWrite: null,
  };
  function update(patch: Partial<PiModelProfile>) {
    const profiles = props.profiles.filter((p) => p !== profile);
    props.onChange({ pi_model_profiles: [...profiles, { ...current, ...patch }] });
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Agent 被动压缩与费用</CardTitle>
        <CardDescription>
          开启后，在 Agent 请求模型前按上下文占用触发 Pi 原生压缩；工具读取后也会检查。超限时最多压缩恢复一次。
          压缩会额外调用当前主模型，增加费用和等待时间，摘要可能丢失细节。原始教学消息仍保存在本地。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <Label>Agent 被动压缩（默认关闭）</Label>
          <Button type="button" size="sm" variant={props.enabled ? "default" : "outline"}
            onClick={() => props.onChange({ pi_compaction_enabled: !props.enabled })}>
            {props.enabled ? "已开启" : "已关闭"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          作用于代码计划、书籍计划和教学 Agent 的每次运行。手动对话压缩与按轮数压缩保持独立。
          下面的配置仅匹配当前所选模型：{props.provider} / {props.model || "请选择模型"}（{props.baseUrl || "默认接口"}）。切换模型或接口后需要分别配置。
        </p>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><Label htmlFor="pi-context">上下文窗口（tokens）</Label>
            <Input id="pi-context" type="number" min={4096} step={1} value={current.contextWindow}
              onChange={(e) => update({ contextWindow: Number(e.target.value) })} /></div>
          <div className="space-y-2"><Label htmlFor="pi-output">最大输出（tokens）</Label>
            <Input id="pi-output" type="number" min={256} step={1} value={current.maxTokens}
              onChange={(e) => update({ maxTokens: Number(e.target.value) })} /></div>
        </div>
        {!profile && <Button type="button" variant="outline" size="sm" disabled={!props.model}
          onClick={() => update({})}>采用上面的窗口配置</Button>}
        <p className="text-xs text-muted-foreground">请按模型或接口文档填写实际窗口；开启压缩前须保存导师模型配置。单价单位为美元 / 百万 tokens，按你的实际 API 套餐填写；留空表示未知，0 表示免费。</p>
        <div className="grid grid-cols-2 gap-4">
          {([
            ["input", "输入单价"], ["output", "输出单价"],
            ["cacheRead", "缓存读取单价"], ["cacheWrite", "缓存写入单价"],
          ] as const).map(([key, label]) => <div className="space-y-2" key={key}>
            <Label htmlFor={`pi-rate-${key}`}>{label}</Label>
            <Input id={`pi-rate-${key}`} type="number" min={0} step="any" placeholder="未知"
              value={current[key] ?? ""} onChange={(e) => update({ [key]: e.target.value === "" ? null : Number(e.target.value) })} />
          </div>)}
        </div>
        <p className="text-xs text-muted-foreground">Pi 按各类 token 分别计费后相加，输出包含服务商计入输出的推理 tokens。这里是估算费用，实际账单以服务商为准；没有价格或没有返回用量时标记为未知。改价只影响后续调用。</p>
        <div className="flex items-center justify-between"><Label>本地累计用量（此次接入后）</Label>
          <Button type="button" size="sm" variant="ghost" onClick={() => void refresh()}>刷新用量</Button></div>
        {report ? <>
          <p className="text-xs text-muted-foreground">统计本地读取 Agent、压缩、主监督官和观察 Agent；普通 Chat 等其他调用暂不包含。未配置价格的调用不计入已知金额。</p>
          {report.totals.length === 0 && <p className="text-sm text-muted-foreground">暂无调用记录</p>}
          {report.totals.map((row) => <p key={row.purpose} className="text-sm">
            {purposeLabel(row.purpose)}：{row.calls} 次请求，已知估算 US${row.known_usd.toFixed(6)}{row.unknown_calls > 0 ? `，另有 ${row.unknown_calls} 次费用未知` : ""}
          </p>)}
          {report.recent.length > 0 && <details className="text-xs"><summary className="cursor-pointer">最近 20 次请求</summary>
            <div className="mt-2 space-y-2">{report.recent.map((row, index) => {
              const usage = JSON.parse(row.usage_json);
              return <p key={index}>{purposeLabel(row.purpose)} · {row.provider}/{row.model} · 输入 {usage.input} / 输出 {usage.output} / 缓存读 {usage.cacheRead} / 写 {usage.cacheWrite} · {row.estimated_usd === null ? "费用未知" : `US$${row.estimated_usd.toFixed(6)}`}</p>;
            })}</div>
          </details>}
        </> : <p className="text-xs text-muted-foreground">暂时无法读取用量，点击刷新重试。</p>}
      </CardContent>
    </Card>
  );
}
