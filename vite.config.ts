import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), tailwindcss()],
  envPrefix: [
    'VITE_FIREBASE_',
    'VITE_TURN_ENDPOINT',
    ...(command === 'serve' && mode === 'development' ? ['VITE_TURN_'] : []),
  ],
}))
