"use client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { DEFAULT_SUPERVISOR_OBSERVERS, type SupervisorObserver } from "@/lib/supervisor-settings";

export function SupervisorSettings({ observers, onChange }: { observers: SupervisorObserver[]; onChange: (value: SupervisorObserver[]) => void }) {
  function update(index: number, patch: Partial<SupervisorObserver>) {
    onChange(observers.map((observer, i) => i === index ? { ...observer, ...patch } : observer));
  }
  return <div className="space-y-4 border-t pt-4">
    <Label>多维度观察 Agent</Label>
    <p className="text-xs text-muted-foreground">导师回复先显示；观察 Agent 通过 write_file 各提交一份编号报告，主监督官调用 read_reports 后再用 write_file 提交结论。工具仅可写入本轮指定文件。最多 6 个维度、同时运行 2 个、整轮最多两分钟。每个模型请求都会增加费用。无法联网验证的内容须标记为未验证。</p>
    {observers.map((observer, index) => <div key={observer.id} className="space-y-3 rounded-lg border p-3">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`observer-name-${observer.id}`}>观察 {index + 1}</Label>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant={observer.enabled ? "default" : "outline"}
            onClick={() => update(index, { enabled: !observer.enabled })}>{observer.enabled ? "已启用" : "已关闭"}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={observers.length <= 1}
            onClick={() => onChange(observers.filter((_, i) => i !== index))}>删除</Button>
        </div>
      </div>
      <Input id={`observer-name-${observer.id}`} aria-label={`观察 ${index + 1} 名称`} value={observer.name} maxLength={60}
        onChange={(e) => update(index, { name: e.target.value })} />
      <Label htmlFor={`observer-prompt-${observer.id}`}>审查职责</Label>
      <Textarea id={`observer-prompt-${observer.id}`} value={observer.instructions} maxLength={4000}
        onChange={(e) => update(index, { instructions: e.target.value })} />
      <Label htmlFor={`observer-model-${observer.id}`}>模型（留空继承监督官，同一供应商和接口）</Label>
      <Input id={`observer-model-${observer.id}`} value={observer.model} placeholder="继承监督官模型"
        onChange={(e) => update(index, { model: e.target.value })} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={observer.sourceAccess}
        onChange={(e) => update(index, { sourceAccess: e.target.checked })} />允许读取当前计划的代码或书籍</label>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1"><Label htmlFor={`observer-tools-${observer.id}`}>读取次数上限（1–8）</Label>
          <Input id={`observer-tools-${observer.id}`} type="number" min={1} max={8} value={observer.maxToolCalls}
            onChange={(e) => update(index, { maxToolCalls: Number(e.target.value) })} /></div>
        <div className="space-y-1"><Label htmlFor={`observer-output-${observer.id}`}>每次输出 tokens（512–4096）</Label>
          <Input id={`observer-output-${observer.id}`} type="number" min={512} max={4096} value={observer.maxOutputTokens}
            onChange={(e) => update(index, { maxOutputTokens: Number(e.target.value) })} /></div>
      </div>
    </div>)}
    <div className="flex gap-2"><Button type="button" variant="outline" size="sm" disabled={observers.length >= 6}
      onClick={() => onChange([...observers, { id: crypto.randomUUID(), name: "新观察维度", enabled: true,
        instructions: "检查本轮教学内容，指出具体问题、依据和纠正建议。", model: "", sourceAccess: false, maxToolCalls: 4, maxOutputTokens: 2048 }])}>添加观察 Agent</Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange(DEFAULT_SUPERVISOR_OBSERVERS.map((o) => ({ ...o })))}>恢复默认维度</Button></div>
    <p className="text-xs text-muted-foreground">修改后点击页面的保存设置。报告保存在应用数据目录的 supervisor 文件夹；从监督结论可查看本轮报告。导师原回复不会自动改写。</p>
  </div>;
}
