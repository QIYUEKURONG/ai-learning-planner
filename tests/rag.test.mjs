import { test } from "node:test";
import assert from "node:assert/strict";
import { splitFunctions, splitText } from "../src/lib/rag/chunks.ts";
import { fuseRanks } from "../src/lib/rag/fusion.ts";

for (const [file, source] of Object.entries({
  "a.ts": "const add = () => { return 1; };",
  "a.java": "class Demo { int add() { return 1; } }",
  "a.py": "def add():\n    return 1",
  "a.c": "int add(void) { return 1; }",
  "a.go": "package main\nfunc add() int { return 1 }",
})) test(file, () => {
  const chunks = splitFunctions(file, source);
  assert.equal(chunks.length, 1);
  assert.match(chunks[0].text, /add[^]*return 1/);
});

test("nested functions remain intact", () => {
  const source = "function outer(){ function inner(){} return inner; }";
  assert.equal(splitFunctions("a.js", source)[0].text, source);
});
test("overlap, headings and validation", () => {
  assert.deepEqual(splitText("a b c d e", "book", 3, 1), ["a b c", " c d e"]);
  assert.equal(splitText("# 第一章\n文\n# 第二章\n书", "book").length, 2);
  assert.throws(() => splitText("测试", "book", 3, 3));
});
test("fusion deduplicates per list", () => {
  assert.deepEqual(fuseRanks([["a","a","b"],["b","c"]]), ["b","a","c"]);
});
