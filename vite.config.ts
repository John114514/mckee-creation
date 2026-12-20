import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('node_modules/@codemirror/lang-markdown') ||
            id.includes('node_modules/@lezer/markdown')
          ) {
            return 'editor-markdown'
          }
          if (
            id.includes('node_modules/@codemirror') ||
            id.includes('node_modules/@lezer')
          ) {
            return 'editor'
          }
          if (
            id.includes('/src/lib/ai') ||
            id.includes('/src/lib/textDiff') ||
            id.includes('/src/components/Ai')
          ) {
            return 'ai-proofread'
          }
          if (
            id.includes('node_modules/markdown-it') ||
            id.includes('node_modules/mdurl') ||
            id.includes('node_modules/linkify-it') ||
            id.includes('node_modules/punycode') ||
            id.includes('node_modules/entities')
          ) {
            return 'markdown'
          }
        },
      },
    },
  },
})