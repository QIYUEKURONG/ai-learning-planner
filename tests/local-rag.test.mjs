import { test } from "node:test";
import assert from "node:assert/strict";
import { createLauncher } from "../electron/local-rag.cjs";

const local = { enabled: true, endpoint: "http://127.0.0.1:19530", embedding: "http://localhost:11434/v1/embeddings", model: "qwen3-embedding:0.6b" };

test("disabled and remote configurations do not launch local services", async () => {
  const calls = [];
  const start = createLauncher(() => {}, {
    startOllama: model => calls.push(model), startMilvus: () => calls.push("milvus"),
  });
  await start({ ...local, enabled: false });
  await start({ ...local, endpoint: "https://remote.example:19530", embedding: "http://localhost.example:11434/v1/embeddings" });
  assert.deepEqual(calls, []);
  await start({ ...local, endpoint: "https://remote.example" });
  assert.deepEqual(calls, [local.model]);
  await start({ ...local, embedding: "https://remote.example/v1/embeddings" });
  assert.deepEqual(calls, [local.model, "milvus"]);
});

test("duplicate triggers share startup and failures allow retry", async () => {
  const logs = [];
  const start = createLauncher(message => logs.push(message), {
    startOllama: () => { throw new Error("offline"); }, startMilvus: () => {},
  });
  await Promise.all([start(local), start(local)]);
  assert.equal(logs.filter(line => line.includes("offline")).length, 1);
  assert.equal(logs.filter(line => line.includes("已就绪")).length, 1);
  await start(local);
  assert.equal(logs.filter(line => line.includes("offline")).length, 2);
});
