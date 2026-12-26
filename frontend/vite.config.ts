import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const apiProxyTarget = env.VITE_API_PROXY_TARGET || "http://localhost:8000";
  const apiProxySecure = env.VITE_API_PROXY_SECURE !== "false";

  console.info(`[vite] API proxy target: ${apiProxyTarget}`);

  return {
    plugins: [react()],
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-router-dom",
        "@tanstack/react-query",
        "antd",
        "antd/locale/zh_CN",
        "@ant-design/icons",
        "@ant-design/pro-components",
        "recharts",
        "echarts",
        "dayjs",
        "axios",
      ],
    },
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: {
        "@": "/src",
      },
    },
    server: {
      port: Number(env.VITE_DEV_PORT || 3000),
      proxy: {
        "/api": {
          target: apiProxyTarget,
          changeOrigin: true,
          secure: apiProxySecure,
          ws: true,
        },
      },
    },
    build: {
      outDir: "dist",
      sourcemap: false,
      minify: "esbuild",
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, "/");
            const nodeModulesIdx = normalized.lastIndexOf("/node_modules/");
            if (nodeModulesIdx === -1) return undefined;
            const pkgPath = normalized.slice(nodeModulesIdx + "/node_modules/".length);

            if (
              pkgPath.startsWith("react/") ||
              pkgPath.startsWith("react-dom/") ||
              pkgPath.startsWith("scheduler/") ||
              pkgPath.startsWith("react-router/") ||
              pkgPath.startsWith("react-router-dom/")
            ) {
              return "react-vendor";
            }
            if (pkgPath.startsWith("@ant-design/pro-")) {
              return "pro-vendor";
            }
            if (
              pkgPath.startsWith("antd/") ||
              pkgPath.startsWith("@ant-design/icons/") ||
              pkgPath.startsWith("@ant-design/icons-svg/") ||
              pkgPath.startsWith("@ant-design/cssinjs/") ||
              pkgPath.startsWith("@ant-design/cssinjs-utils/") ||
              pkgPath.startsWith("@ant-design/colors/") ||
              pkgPath.startsWith("@ant-design/fast-color/")
            ) {
              return "antd-vendor";
            }
            if (pkgPath.startsWith("recharts/")) {
              return "charts-vendor";
            }
            if (pkgPath.startsWith("echarts/") || pkgPath.startsWith("zrender/")) {
              return "echarts-vendor";
            }
            if (pkgPath.startsWith("@xyflow/")) {
              return "flow-vendor";
            }
            if (pkgPath.startsWith("axios/") || pkgPath.startsWith("dayjs/")) {
              return "utils-vendor";
            }
            return undefined;
          },
        },
      },
      chunkSizeWarningLimit: 1000,
    },
  };
});
