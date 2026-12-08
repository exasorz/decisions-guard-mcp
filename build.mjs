import * as esbuild from "esbuild";

const shared = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: false,
  logLevel: "info",
};

await esbuild.build({
  ...shared,
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.cjs",
  banner: { js: "#!/usr/bin/env node" },
});

await esbuild.build({
  ...shared,
  entryPoints: ["src/hook-main.ts"],
  outfile: "dist/hook.cjs",
  banner: { js: "#!/usr/bin/env node" },
});

console.log("Bundle succeeded: dist/index.cjs, dist/hook.cjs");
