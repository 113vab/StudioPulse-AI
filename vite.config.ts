import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { studioPulseLocalApiPlugin } from './api/_dev/viteApiMiddleware.ts'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), studioPulseLocalApiPlugin()],
})
