import tailwindPlugin from "bun-plugin-tailwind";
import { rm, cp, readFile, writeFile } from "node:fs/promises";
await rm("/tmp/bt-pages",{force:true,recursive:true});
const r = await Bun.build({entrypoints:["./client/index.html"],outdir:"/tmp/bt-pages",minify:true,splitting:true,define:{"process.env.NODE_ENV":JSON.stringify("production")},naming:{asset:"assets/[name]-[hash].[ext]",chunk:"assets/[name]-[hash].[ext]",entry:"[name].[ext]"},plugins:[tailwindPlugin]});
if(!r.success){for(const l of r.logs)console.error(l);process.exit(1);}
await cp("./client/public","/tmp/bt-pages",{recursive:true});
let html=await readFile("/tmp/bt-pages/index.html","utf8");
html=html.replace(/\.\/assets\/manifest-[^"]+\.webmanifest/g,"./manifest.webmanifest").replace(/\.\/assets\/icon-192-[^"]+\.png/g,"./icon-192.png");
await writeFile("/tmp/bt-pages/index.html",html);
for(const o of r.outputs)console.log(o.path,o.size);
