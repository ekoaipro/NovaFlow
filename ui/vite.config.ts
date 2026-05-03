import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [vue()],
  root: dir,
  base: "./",
  publicDir: resolve(dir, "../public-ext"),
  build: {
    outDir: resolve(dir, "../dist"),
    emptyOutDir: false,
    sourcemap: false,
    minify: "esbuild",
    esbuild: {
      drop: ["console", "debugger"],
    },
    rollupOptions: {
      input: resolve(dir, "index.html"),
      output: {
        entryFileNames: "popup.js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
