import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

// Port 5199 avoids the product frontend (5173), Grafana (3000/3001/13000),
// Prometheus (9090/9091/19090) and the Performance Lab (8099).
export default defineConfig({
  plugins: [react()],
  base: "./",
  server: { port: 5199, strictPort: true, host: "127.0.0.1" },
  preview: { port: 5198, strictPort: true, host: "127.0.0.1" },
  build: { chunkSizeWarningLimit: 8000 },
})
