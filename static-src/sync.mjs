// 把 server/src 里的提示词和联网检索代码内联进 static-src/api.ts（静态版是单文件，
// 不能 import 服务端模块）。改了 server/src/prompts.ts 或 research.ts 之后运行：
//   node static-src/sync.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", "server", "src", p), "utf8");
const strip = (s) => s.replace(/^export (async function|function|const|type|interface)/gm, "$1");
const block =
  "// <<SYNC:BEGIN>> 以下由 static-src/sync.mjs 从 server/src/prompts.ts、research.ts 生成，不要手改\n" +
  strip(read("prompts.ts")) + "\n" + strip(read("research.ts")) +
  "\n// <<SYNC:END>>";

const target = join(here, "api.ts");
let api = readFileSync(target, "utf8");
const re = /\/\/ <<SYNC:BEGIN>>[\s\S]*?\/\/ <<SYNC:END>>/;
if (!re.test(api)) throw new Error("api.ts 里没找到 SYNC 标记");
writeFileSync(target, api.replace(re, () => block));
console.log("synced", block.length, "chars");
