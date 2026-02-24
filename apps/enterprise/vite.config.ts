import { defineConfig, PluginOption } from "vite"
import { solidStart } from "@solidjs/start/config"
import { nitro } from "nitro/vite"
import tailwindcss from "@tailwindcss/vite"

const isProd = process.env.NODE_ENV === "production"

const nitroConfig: any = (() => {
  const target = process.env.NEOCODE_DEPLOYMENT_TARGET
  if (target === "cloudflare") {
    return {
      compatibilityDate: "2024-09-19",
      preset: "cloudflare_module",
      cloudflare: {
        nodeCompat: true,
      },
    }
  }
  return {}
})()

export default defineConfig({
  plugins: [
    tailwindcss(),
    solidStart() as PluginOption,
    nitro({
      ...nitroConfig,
      baseURL: process.env.NEOCODE_BASE_URL,
    }),
  ],

  server: {
    host: "0.0.0.0",
    allowedHosts: true,
  },

  worker: {
    format: "es",
  },

  build: {
    sourcemap: false, // 🔥 big memory saver
    minify: "esbuild", // faster + lighter than terser
    cssMinify: true,

    rollupOptions: {
      output: {
        manualChunks: undefined, // prevents chunk explosion
      },
    },

    chunkSizeWarningLimit: 2000,
  },

  esbuild: {
    legalComments: "none",
  },

  optimizeDeps: {
    include: [],
    exclude: ["@solidjs/start", "nitro"],
  },
})