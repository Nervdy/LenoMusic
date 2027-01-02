import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "LenoMusic",
  identifier: "com.nervdy.lenomusic",
  version: "0.3.0",
  devUrl: "http://localhost:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "dist",
  bindings: "src/mygo.ts",
  out: "build",
  resourcesExclude: [
    "**/downloads/**",
    "**/_lrc_tmp/**",
    "**/test/**",
    "**/tests/**",
    "**/examples/**",
    "**/native/**",
    "**/.lenocache/**",
    "**/.git/**",
    "**/.DS_Store",
  ],
});
