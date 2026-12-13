"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";

export function MaterialSwitch({ plan, book }: { plan: string; book: boolean }) {
  const [setting, setSetting] = useState({ enabled: 0, status: "", size: book ? 800 : 600, overlap: book ? 120 : 100 });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const result = await fetch("/api/knowledge?plan=" + plan).then(response => response.json());
      if (stopped || !result.setting) return;
      setSetting(result.setting);
      if (/正在扫描|索引中/.test(result.setting.status)) timer = setTimeout(refresh, 2000);
    }
    if (!busy) refresh().catch(() => toast.error("读取资料库状态失败"));
    return () => { stopped = true; clearTimeout(timer); };
  }, [plan, busy]);
  async function save(enabled: boolean) {
    setBusy(true);
    try {
      const response = await fetch("/api/knowledge", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...setting, action: "configure", plan, enabled }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setSetting(data.setting);
    } catch (error) {
      toast.error((error as Error).message);
    } finally { setBusy(false); }
  }
  return <details>
    <summary className="cursor-pointer">资料库 · {setting.enabled ? setting.status : "关闭"}</summary>
    <div className="my-2 space-y-2 max-w-sm">
      <p>源码按完整函数切分。若配置外部向量或精排服务，会发送查询和资料片段。关闭仅停用，不清除已有索引。</p>
      {(["size", "overlap"] as const).map(field => <label key={field} className="mr-2">
        {field === "size" ? "文本窗口" : "重叠量"}
        <input type="number" className="ml-1 w-16 border rounded p-1" value={setting[field]}
          onChange={event => setSetting({ ...setting, [field]: Number(event.target.value) })} />
      </label>)}
      <div className="flex gap-4">
        <button disabled={busy} className="underline" onClick={() => save(true)}>{setting.enabled ? "更新索引" : "开启并索引"}</button>
        {!!setting.enabled && <button disabled={busy} onClick={() => save(false)}>关闭</button>}
      </div>
    </div>
  </details>;
}
