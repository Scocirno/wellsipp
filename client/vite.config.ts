import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        /** 默认 worker；联调编排器（含 Worker 列表接口）请设 VITE_API_PROXY_TARGET=http://127.0.0.1:17180 */
        target: process.env.VITE_API_PROXY_TARGET || "http://127.0.0.1:17080",
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
