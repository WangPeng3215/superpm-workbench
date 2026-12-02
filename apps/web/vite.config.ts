import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import rootManifest from "../../package.json";

const buildVersion = process.env.SUPERPM_BUILD_VERSION || rootManifest.version;
const edition = process.env.SUPERPM_EDITION || "full";
if (!["full", "lite"].includes(edition))
  throw new Error("SUPERPM_EDITION 必须为 full 或 lite");
const lite = edition === "lite";
const apiPort = Number(process.env.SUPERPM_API_PORT || (lite ? 3002 : 3001));
const webPort = Number(process.env.SUPERPM_WEB_PORT || (lite ? 5174 : 5173));
if (
  [apiPort, webPort].some(
    (port) => !Number.isInteger(port) || port < 1 || port > 65535,
  )
)
  throw new Error("SUPERPM_API_PORT 和 SUPERPM_WEB_PORT 必须为有效端口");

export default defineConfig({
  plugins: [
    vue(),
    {
      name: "superpm-product-title",
      transformIndexHtml(html) {
        return html.replace(
          /<title>.*?<\/title>/,
          `<title>${lite ? "superPM-workbench-lite · 本地个人版" : "superPM-workbench · 团队完整版"}</title>`,
        );
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion),
    __APP_EDITION__: JSON.stringify(edition),
  },
  server: {
    port: webPort,
    strictPort: true,
    proxy: { "/api": `http://127.0.0.1:${apiPort}` },
  },
  build: { outDir: lite ? "dist-lite" : "dist", chunkSizeWarningLimit: 1500 },
});
