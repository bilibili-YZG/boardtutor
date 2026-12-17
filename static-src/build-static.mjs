import tailwindPlugin from "bun-plugin-tailwind";
import { rm } from "node:fs/promises";
await rm("/tmp/bt-pages",{force:true,recursive:true});
const r = await Bun.build({
  entrypoints:["./client/index.html"], outdir:"/tmp/bt-pages", minify:true,
  define:{"process.env.NODE_ENV":JSON.stringify("production")},
  naming:{asset:"assets/[name]-[hash].[ext]",chunk:"assets/[name]-[hash].[ext]",entry:"[name].[ext]"},
  plugins:[tailwindPlugin],
});
if(!r.success){ for(const l of r.logs) console.error(l); process.exit(1); }
for(const o of r.outputs) console.log(o.path, o.size);
