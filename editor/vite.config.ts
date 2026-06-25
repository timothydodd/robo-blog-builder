import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const EDITOR_PORT = Number(process.env.EDITOR_PORT) || 5174;
const UI_PORT = Number(process.env.VITE_UI_PORT) || 5173;
// VITE_HOST=0.0.0.0 when running in Docker so the mapped port is reachable.
const HOST = process.env.VITE_HOST || "localhost";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  server: {
    host: HOST,
    port: UI_PORT,
    strictPort: true,
    proxy: {
      "/api":    { target: `http://localhost:${EDITOR_PORT}`, changeOrigin: true },
      "/images": { target: `http://localhost:${EDITOR_PORT}`, changeOrigin: true },
    },
  },
});
