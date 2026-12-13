import { Lang, parse, registerDynamicLanguage, type SgNode } from "@ast-grep/napi";
import java from "@ast-grep/lang-java";
import python from "@ast-grep/lang-python";
import go from "@ast-grep/lang-go";
import cParser from "@ast-grep/lang-c";
import { encode, decode } from "gpt-tokenizer";
import { extname } from "node:path";

const languages = new Map([
  [".js", Lang.JavaScript], [".jsx", Lang.JavaScript], [".ts", Lang.TypeScript],
  [".tsx", Lang.Tsx], [".java", "java"], [".py", "python"], [".go", "go"], [".c", "c"],
]);
const functions = new Set(["function_declaration", "function_definition", "method_definition",
  "constructor_declaration", "method_declaration", "generator_function_declaration",
  "arrow_function", "function_expression", "generator_function"]);
let registered = false;

export function splitFunctions(file: string, content: string) {
  const language = languages.get(extname(file).toLowerCase());
  if (!language) throw new Error("暂不支持此源码类型：" + file);
  if (!registered) {
    registerDynamicLanguage({ java, python, go, c: cParser });
    registered = true;
  }
  const chunks: { text: string; file: string; startLine: number; endLine: number }[] = [];
  function visit(node: SgNode) {
    if (functions.has(String(node.kind()))) {
      const parent = node.parent();
      const unit = parent && ["variable_declarator", "decorated_definition"].includes(String(parent.kind())) ? parent : node;
      const range = unit.range();
      chunks.push({ file, text: unit.text(), startLine: range.start.line + 1, endLine: range.end.line + 1 });
      return;
    }
    for (const child of node.children()) if (child.isNamed()) visit(child);
  }
  visit(parse(language, content).root());
  return chunks;
}

export function splitText(content: string, kind: "book" | "document",
  size = kind === "book" ? 800 : 600, overlap = kind === "book" ? 120 : 100) {
  if (!Number.isSafeInteger(size) || !Number.isSafeInteger(overlap) || overlap < 0 || size <= overlap) {
    throw new Error("切分参数必须满足 0 ≤ overlap < chunk size");
  }
  const chunks: string[] = [];
  for (const section of content.split(/(?=^(?:#{1,6}\s|第[一二三四五六七八九十百零\d]+章))/mu)) {
    const tokens = encode(section, { allowedSpecial: "all" });
    for (let start = 0; start < tokens.length;) {
      let end = Math.min(tokens.length, start + size);
      while (end > start && decode(tokens.slice(start, end)).endsWith("�") && end < tokens.length) end--;
      if (end === start) throw new Error("窗口无法容纳完整字符");
      chunks.push(decode(tokens.slice(start, end)));
      if (end === tokens.length) break;
      let next = Math.max(start + 1, end - overlap);
      while (next < end && decode(tokens.slice(next, end)).startsWith("�")) next++;
      start = next;
    }
  }
  return chunks;
}
