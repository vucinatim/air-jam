import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { MATCH_PORT } from "./src/game/tuning";

// The page and its match share one address, so a friend needs only one.
const matchPort = Number(process.env.SUZU_MATCH_PORT ?? MATCH_PORT);
const proxy = {
  "/match": { target: `ws://127.0.0.1:${matchPort}`, ws: true },
  "/meet": { target: `ws://127.0.0.1:${matchPort + 1}`, ws: true },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 4870, strictPort: true, proxy },
  preview: { proxy },
  build: { target: "esnext" },
  worker: { format: "es" },
});
