const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: sleep } = require("node:timers/promises");
const path = require("node:path");
const os = require("node:os");

const execute = promisify(execFile);
const docker = "/Applications/Docker.app/Contents/Resources/bin/docker";
const home = os.homedir();
const binary = path.join(home, "Library/Application Support/ai-learning-planner/ollama-0.13.5/ollama");
const socket = "unix://" + path.join(home, ".docker/run/docker.sock");

function managed(address, port, pathname) {
  try {
    const url = new URL(address);
    return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)
      && url.port === port && url.pathname.replace(/\/$/, "") === pathname;
  } catch {
    return false;
  }
}

async function waitReady(check, service, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(1500);
  }
  throw new Error(service + " 启动超时");
}

async function reachable(url) {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(2000) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

async function run(program, args) {
  const result = await execute(program, args, { timeout: 10000 });
  return result.stdout.trim();
}

async function startOllama(model) {
  const ready = () => reachable("http://127.0.0.1:11434/api/version");
  if (!await ready()) {
    const label = "local.ai-learning-planner.ollama";
    const registered = await run("/bin/launchctl", ["list", label]).then(() => true, () => false);
    await run("/bin/launchctl", registered ? ["start", label] : [
      "submit", "-l", label, "--", "/usr/bin/env", "OLLAMA_HOST=127.0.0.1:11434", binary, "serve",
    ]);
    await waitReady(ready, "Ollama", 30000);
  }
  const response = await fetch("http://127.0.0.1:11434/api/tags", { redirect: "error", signal: AbortSignal.timeout(5000) });
  const { models } = await response.json();
  if (!models.some(entry => entry.name === model || entry.name === model + ":latest")) {
    throw new Error("本机未找到配置的模型，请先下载");
  }
}

async function startMilvus() {
  const ready = () => reachable("http://127.0.0.1:9091/healthz");
  if (await ready()) return;
  const cli = (...args) => run(docker, ["--host", socket, ...args]);
  const available = () => cli("info", "--format", "{{.ServerVersion}}").then(() => true, () => false);
  if (!await available()) {
    await run("/usr/bin/open", ["-g", "/Applications/Docker.app"]);
    await waitReady(available, "Docker Desktop", 120000);
  }
  const running = await cli("inspect", "--type", "container", "--format", "{{.State.Running}}", "planner-milvus");
  if (running !== "true") await cli("start", "planner-milvus");
  await waitReady(ready, "Milvus", 90000);
}

function createLauncher(log, services = { startOllama, startMilvus }) {
  const pending = new Map();
  function ensure(name, start) {
    if (!pending.has(name)) {
      log("[RAG] 检查 " + name);
      const task = Promise.resolve().then(start)
        .then(() => log("[RAG] " + name + " 已就绪"))
        .catch(error => log("[RAG] " + name + " 启动失败：" + error.message))
        .finally(() => pending.delete(name));
      pending.set(name, task);
    }
    return pending.get(name);
  }
  return async config => {
    if (config?.enabled !== true) return;
    const jobs = [];
    if (managed(config.embedding, "11434", "/v1/embeddings")) {
      jobs.push(ensure("Ollama", () => services.startOllama(config.model)));
    }
    if (managed(config.endpoint, "19530", "")) jobs.push(ensure("Milvus", services.startMilvus));
    await Promise.all(jobs);
  };
}

module.exports = { createLauncher };

