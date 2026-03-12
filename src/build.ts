import { buildAssets } from "./lib/assets.ts";

await buildAssets({ minify: true });

console.log("Built client assets.");
