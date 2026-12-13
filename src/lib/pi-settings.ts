/** Pi rates use USD per million tokens; null means unknown, zero means free. */
export interface PiModelProfile {
  provider: string;
  model: string;
  baseUrl: string;
  contextWindow: number;
  maxTokens: number;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export function normalizePiBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function parsePiProfiles(value: unknown): PiModelProfile[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error("模型计费配置必须是数组，最多 100 项");
  const seen = new Set<string>();
  return value.map((item: PiModelProfile) => {
    if (!item || typeof item.provider !== "string" || !item.provider.trim() ||
        typeof item.model !== "string" || !item.model.trim() || typeof item.baseUrl !== "string") {
      throw new Error("模型计费配置缺少提供商、模型或接口地址");
    }
    if (!Number.isSafeInteger(item.contextWindow) || item.contextWindow < 4096 || item.contextWindow > 10000000 ||
        !Number.isSafeInteger(item.maxTokens) || item.maxTokens < 256 || item.maxTokens >= item.contextWindow) {
      throw new Error("上下文窗口至少 4096，输出上限至少 256 且小于上下文窗口");
    }
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
      if (item[key] !== null && (typeof item[key] !== "number" || !Number.isFinite(item[key]) || item[key] < 0 || item[key] > 1000000)) {
        throw new Error("单价须为非负有限数字；未知价格请留空");
      }
    }
    const profile = { ...item, provider: item.provider.trim(), model: item.model.trim(), baseUrl: normalizePiBaseUrl(item.baseUrl) };
    const identity = JSON.stringify([profile.provider, profile.model, profile.baseUrl]);
    if (seen.has(identity)) throw new Error("模型计费配置重复");
    seen.add(identity);
    return profile;
  });
}

export function findPiProfile(profiles: PiModelProfile[], provider: string, model: string, baseUrl: string) {
  return profiles.find((p) => p.provider === provider && p.model === model && p.baseUrl === normalizePiBaseUrl(baseUrl));
}

export function hasKnownPiPrice(profile: PiModelProfile | undefined, usage: { input: number; output: number; cacheRead: number; cacheWrite: number }) {
  return !!profile && (["input", "output", "cacheRead", "cacheWrite"] as const)
    .every((key) => usage[key] === 0 || profile[key] !== null);
}
