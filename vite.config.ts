import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // The version shown in the header, such as 0.1.0-test.2.
  define: { __FORGE_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 5174, strictPort: true },
  build: { target: "es2021", outDir: "dist" },
});
