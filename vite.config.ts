import path from 'path'
import type { HtmlTagDescriptor, PluginOption } from 'vite'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import { createSvgIconsPlugin } from 'vite-plugin-svg-icons'
import { version } from './package.json'

function bootPreloadPlugin(): PluginOption {
  return {
    name: 'leon-boot-preload',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const bundle = ctx.bundle
        if (!bundle)
          return html

        type BundleItem = NonNullable<typeof ctx.bundle>[string]
        type ChunkItem = Extract<BundleItem, { type: 'chunk' }> & {
          viteMetadata?: { importedCss?: Set<string> }
        }

        const mainChunk = Object.values(bundle).find(
          (item): item is ChunkItem =>
            item.type === 'chunk' && item.facadeModuleId?.replace(/\\/g, '/').endsWith('/src/main.ts') === true,
        )
        if (!mainChunk)
          return html

        const tags: HtmlTagDescriptor[] = []
        const seenHrefs = new Set<string>()
        const collectDeps = (rootChunkFile: string) => {
          const visited = new Set<string>()
          const js: string[] = []
          const css: string[] = []
          const walk = (chunkFile: string) => {
            if (visited.has(chunkFile))
              return
            visited.add(chunkFile)
            const chunk = bundle[chunkFile] as BundleItem | undefined
            if (!chunk || chunk.type !== 'chunk')
              return
            if (!chunk.isEntry)
              js.push(`/${chunkFile}`)
            for (const imp of chunk.imports)
              walk(imp)
            const viteMeta = (chunk as ChunkItem).viteMetadata
            if (viteMeta?.importedCss) {
              for (const cssFile of viteMeta.importedCss)
                css.push(`/${cssFile}`)
            }
          }
          walk(rootChunkFile)
          return {
            js: Array.from(new Set(js)),
            css: Array.from(new Set(css)),
          }
        }

        const mainDeps = collectDeps(mainChunk.fileName)
        for (const href of mainDeps.js) {
          if (!seenHrefs.has(href)) {
            seenHrefs.add(href)
            tags.push({
              tag: 'link',
              attrs: { rel: 'modulepreload', crossorigin: true, href },
              injectTo: 'head',
            })
          }
        }
        for (const cssHref of mainDeps.css) {
          if (!seenHrefs.has(cssHref)) {
            seenHrefs.add(cssHref)
            tags.push({
              tag: 'link',
              attrs: { 'rel': 'preload', 'as': 'style', 'data-leon-boot-css': '1', 'href': cssHref },
              injectTo: 'head',
            })
          }
        }

        const homeChunk = Object.values(bundle).find(
          (item): item is ChunkItem =>
            item.type === 'chunk'
            && item.isDynamicEntry
            && (
              item.facadeModuleId?.replace(/\\/g, '/').endsWith('/src/views/home/index.vue') === true
              || item.moduleIds.some(id => id.replace(/\\/g, '/').endsWith('/src/views/home/index.vue'))
            ),
        )
        if (homeChunk) {
          const homeDeps = collectDeps(homeChunk.fileName)
          const jsList = homeDeps.js.filter(href => !seenHrefs.has(href)).join(',')
          const cssList = homeDeps.css.filter(href => !seenHrefs.has(href)).join(',')
          tags.push({
            tag: 'meta',
            attrs: {
              name: 'leon-home-preload',
              content: `${jsList}|${cssList}`,
            },
            injectTo: 'head',
          })
        }

        return { html, tags }
      },
    },
  }
}

function setupPlugins(env: ImportMetaEnv): PluginOption[] {
  return [
    vue(),
    bootPreloadPlugin(),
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
    esbuild: {
      drop: ['console'],
    },
    build: {
      reportCompressedSize: false,
      sourcemap: false,
      commonjsOptions: {
        ignoreTryCatch: false,
      },
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (
              id.includes('/node_modules/vue/')
              || id.includes('/node_modules/@vue/')
              || id.includes('/node_modules/pinia/')
              || id.includes('/node_modules/vue-router/')
              || id.includes('/node_modules/vue-i18n/')
              || id.includes('/node_modules/vue-demi/')
            )
              return 'vue-vendor'
          },
        },
      },
    },
  }
})
