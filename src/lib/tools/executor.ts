import { Type, type TSchema } from "typebox";
import { Value } from "typebox/value";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { getDb } from "@/db/schema";

const output = Type.Object({
  content: Type.Array(Type.Object({ type: Type.Literal("text"), text: Type.String() }), { minItems: 1 }),
  details: Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()])),
});
export type Permission = "filesystem.read" | "filesystem.search" | "knowledge.read" | "learning.read" | "reports.read" | "reports.write";
export type ToolDefinition = Readonly<{
  name: string;
  label: string;
  version: string;
  description: string;
  input_model: TSchema;
  output_model: TSchema;
  error_codes: readonly string[];
  permission: Permission;
  risk: "low" | "medium" | "high";
  timeout_s: number;
  retry: Readonly<{ attempts: number; delay_ms: number }>;
  audit_fields: readonly string[];
  dependencies: readonly string[];
  execution_mode: "parallel" | "sequential";
  handler: AgentTool["execute"];
}>;

export function defineTool(tool: AgentTool, permission: Permission, timeout = 10, attempts = 1): ToolDefinition {
  return Object.freeze({
    name: tool.name, label: tool.label, version: "1.0.0", description: tool.description,
    input_model: { ...tool.parameters, additionalProperties: false }, output_model: output,
    permission, risk: "low", timeout_s: timeout,
    retry: Object.freeze({ attempts, delay_ms: 150 }),
    execution_mode: permission.startsWith("reports.") || permission === "knowledge.read" ? "sequential" : "parallel",
    audit_fields: Object.freeze(tool.name === "read_file" ? ["limit","offset"] : []),
    dependencies: Object.freeze([permission.startsWith("filesystem.") ? "source" : permission.startsWith("reports.") ? "reports" : "sqlite"]),
    error_codes: Object.freeze(["INVALID_ARGUMENTS","INVALID_OUTPUT","PERMISSION_DENIED","APPROVAL_REQUIRED",
      "DEPENDENCY_UNAVAILABLE","TOOL_TIMEOUT","TOOL_CANCELLED","EXECUTION_FAILED"]),
    handler: tool.execute,
  });
}

export type ToolEvent = {
  runId: string; agent: string; label: string; tool: string; file?: string;
  status: string; durationMs: number; time: number;
};
export type ToolListener = (event: ToolEvent) => void;

type Context = {
  onTool?: ToolListener; file?: string;
  runId: string; agent: string; planId?: string; names: readonly string[];
  permissions: ReadonlySet<Permission>; healthy: (dependency: string) => boolean;
};

export function adapt(definition: ToolDefinition, context: Context): AgentTool {
  const { name, label, description, execution_mode, input_model } = definition;
  return { name, label, description, parameters: input_model, executionMode: execution_mode,
    async execute(callId, args, parent, update) {
      const start = performance.now();
      const deadline = AbortSignal.timeout(definition.timeout_s * 1000);
      const signal = parent ? AbortSignal.any([deadline, parent]) : deadline;
      let attempts = 0;
      let status = "EXECUTION_FAILED";
      const audit: Record<string, number> = {};
      function fail(code: string): never {
        status = code;
        throw new Error(code);
      }
      try {
        if (!context.names.includes(name) || !context.permissions.has(definition.permission)) fail("PERMISSION_DENIED");
        if (definition.risk !== "low") fail("APPROVAL_REQUIRED");
        if (!Value.Check(input_model, args)) fail("INVALID_ARGUMENTS");
        for (const field of definition.audit_fields) {
          const value = (args as Record<string, unknown>)[field];
          if (typeof value === "number") audit[field] = value;
        }
        if (!definition.dependencies.every(context.healthy)) fail("DEPENDENCY_UNAVAILABLE");
        while (true) {
          signal.throwIfAborted();
          attempts++;
          let abort!: () => void;
          const stopped = new Promise<never>((_, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
          });
          try {
            const result = await Promise.race([definition.handler(callId,args,signal,update), stopped]);
            signal.throwIfAborted();
            if (!Value.Check(definition.output_model, result)) fail("INVALID_OUTPUT");
            status = "OK";
            return result;
          } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code;
            if (signal.aborted || attempts >= definition.retry.attempts ||
                !["SQLITE_BUSY","EAGAIN","ETIMEDOUT","ECONNRESET"].includes(code || "")) throw error;
            await Promise.race([new Promise(resolve => setTimeout(resolve, definition.retry.delay_ms * attempts)), stopped]);
          } finally {
            signal.removeEventListener("abort", abort);
          }
        }
      } catch {
        if (signal.aborted) status = deadline.aborted ? "TOOL_TIMEOUT" : "TOOL_CANCELLED";
        throw new Error(name + " · " + status);
      } finally {
        const durationMs = Math.round(performance.now() - start);
        getDb().prepare(`INSERT INTO tool_execution_log
          (run_id,call_id,plan_id,agent,name,version,risk,arguments_json,status,attempts,duration_ms)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(context.runId,callId,context.planId ?? null,context.agent,name,
            definition.version,definition.risk,JSON.stringify(audit),status,attempts,durationMs);
        context.onTool?.({
          runId: context.runId, agent: context.agent, label: context.agent, tool: name,
          ...(context.file ? { file: context.file } : {}), status, durationMs, time: Date.now(),
        });
      }
    }
  };
}
