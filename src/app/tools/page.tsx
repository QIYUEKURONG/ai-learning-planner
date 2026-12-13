"use client";

import { ToolPanel } from "@/components/tool-panel";
import { useRouter } from "next/navigation";

export default function ToolsPage() {
  const router = useRouter();
  return <main className="h-screen overflow-y-auto">
    <div className="max-w-4xl mx-auto px-6 py-10 space-y-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Agent 工具集</h1>
        <button className="rounded-lg border px-4 py-2 text-sm" onClick={()=>router.back()}>返回</button>
      </header>
      <ToolPanel/>
    </div>
  </main>;
}
