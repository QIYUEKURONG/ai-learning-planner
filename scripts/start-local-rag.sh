#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
ollama="$HOME/Library/Application Support/ai-learning-planner/ollama-0.13.5/ollama"
if ! docker info >/dev/null 2>&1; then
  open -a Docker
  for attempt in {1..60}; do
    if docker info >/dev/null 2>&1; then break; fi
    sleep 2
  done
fi
docker info >/dev/null
if docker container inspect planner-milvus >/dev/null 2>&1; then
  docker start planner-milvus >/dev/null
else
  docker run -d --name planner-milvus --restart unless-stopped \
    -e ETCD_USE_EMBED=true -e ETCD_DATA_DIR=/var/lib/milvus/etcd \
    -e ETCD_CONFIG_PATH=/milvus/configs/embedEtcd.yaml \
    -e COMMON_STORAGETYPE=local -e DEPLOY_MODE=STANDALONE \
    -v planner-milvus:/var/lib/milvus -v "$PWD/rag-etcd.yaml:/milvus/configs/embedEtcd.yaml:ro" \
    -p 127.0.0.1:19530:19530 -p 127.0.0.1:9091:9091 milvusdb/milvus:v2.6.9 milvus run standalone
fi
if ! curl --noproxy '*' -fs --max-time 3 http://127.0.0.1:11434/api/version >/dev/null; then
  test -x "$ollama" || { echo "未找到本地 Ollama：$ollama"; exit 1; }
  launchctl submit -l local.ai-learning-planner.ollama -- /usr/bin/env OLLAMA_HOST=127.0.0.1:11434 "$ollama" serve
fi
for attempt in {1..45}; do
  if curl --noproxy '*' -fs --max-time 2 http://127.0.0.1:9091/healthz >/dev/null &&
     curl --noproxy '*' -fs --max-time 2 http://127.0.0.1:11434/api/version >/dev/null; then break; fi
  sleep 2
done
node --input-type=module -e '
import assert from "node:assert/strict";
async function post(url, body) {
  const response = await fetch(url, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body), signal:AbortSignal.timeout(30000)});
  assert.ok(response.ok, url + " HTTP " + response.status);
  return response.json();
}
const vector = await post("http://127.0.0.1:11434/v1/embeddings", {model:"qwen3-embedding:0.6b",input:["本地知识库检测"]});
assert.equal(vector.data[0].embedding.length,1024);
assert.ok(vector.data[0].embedding.every(Number.isFinite));
const result = await post("http://127.0.0.1:19530/v2/vectordb/collections/list",{});
assert.equal(result.code,0);
console.log("Qwen3：1024 维；Milvus 可连接，集合数：" + result.data.length + "。请在个人知识库点击检测服务验证实际召回。");
'
