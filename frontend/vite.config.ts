import { defineConfig } from 'vite'

/** Split the big third-party dependencies into their own chunks so they
 * cache across deploys: a release that only changes app code does not make
 * repeat visitors re-download React, the router or the Supabase client.
 * Route chunks stay lazy-loaded as before; this only regroups shared code,
 * it does not change what the first visit downloads. */
export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('node_modules/react-router')) return 'router-vendor'
          if (id.includes('node_modules/@supabase')) return 'supabase-vendor'
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) return 'react-vendor'
          return undefined
        },
      },
    },
  },
})
