import path from 'path'
import { version } from './package.json'
import type { PluginOption } from 'vite'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import { createSvgIconsPlugin } from 'vite-plugin-svg-icons'

function resolveManualChunk(id: string): string | undefined {
  const normalizedId = id.replace(/\\/g, '/')
  const marker = '/node_modules/'
  const idx = normalizedId.lastIndexOf(marker)
  if (idx === -1)
    return undefined

  const rest = normalizedId.slice(idx + marker.length)
  const parts = rest.split('/')
  const rawFirst = parts[0]?.split('?')[0]
  if (!rawFirst)
    return undefined
  const pkg = rawFirst.startsWith('@')
    ? `${rawFirst}/${parts[1]?.split('?')[0] ?? ''}`
    : rawFirst

  if (
    pkg === 'naive-ui'
    || pkg === 'vooks'
    || pkg === 'seemly'
    || pkg === 'css-render'
    || pkg.startsWith('@css-render/')
    || pkg === 'treemate'
    || pkg === 'evtd'
  )
    return 'vendor-naive'

  if (
    pkg === 'vue'
    || pkg.startsWith('@vue/')
    || pkg === 'vue-router'
    || pkg === 'pinia'
    || pkg === 'vue-i18n'
    || pkg.startsWith('@intlify/')
    || pkg.startsWith('@vueuse/')
  )
    return 'vendor-vue'

  if (pkg.startsWith('@iconify/'))
    return 'vendor-iconify'

  if (
    pkg === 'axios'
    || pkg === 'crypto-js'
    || pkg === 'vue-draggable-plus'
    || pkg === 'sortablejs'
  )
    return 'vendor-utils'

  return undefined
}

function setupPlugins(env: ImportMetaEnv): PluginOption[] {
  return [
    vue(),
    env.VITE_GLOB_APP_PWA === 'true' && VitePWA({
      injectRegister: 'auto',
      manifest: {
        name: 'Leon Panel',
        short_name: 'Leon Panel',
        theme_color: '#09090B',
        background_color: '#F4F1EA',
        display: 'standalone',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
    createSvgIconsPlugin({
      iconDirs: [path.resolve(process.cwd(), 'src/assets/svg-icons')],
      symbolId: '[name]',
    }),
  ]
}

export default defineConfig((env) => {
  const viteEnv = loadEnv(env.mode, process.cwd()) as unknown as ImportMetaEnv

  return {
    define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version) },
    resolve: {
      alias: {
        '@': path.resolve(process.cwd(), 'src'),
      },
    },
    plugins: setupPlugins(viteEnv),
    server: {
      host: '0.0.0.0',
      port: 1002,
      open: false,
      proxy: {
        '/api': {
          target: viteEnv.VITE_APP_API_BASE_URL,
          changeOrigin: true, // 允许跨域
          rewrite: path => path.replace('/api/', '/api/'),
        },
        '/uploads': {
          target: viteEnv.VITE_APP_API_BASE_URL,
          changeOrigin: true, // 允许跨域
          rewrite: path => path.replace('/uploads/', '/uploads/'),
        },
      },
    },
    build: {
      reportCompressedSize: false,
      sourcemap: false,
      commonjsOptions: {
        ignoreTryCatch: false,
      },
      rollupOptions: {
        output: {
          manualChunks: resolveManualChunk,
        },
      },
      terserOptions: {
        compress: {
          drop_console: true,
        },
      },
    },
  }
})
