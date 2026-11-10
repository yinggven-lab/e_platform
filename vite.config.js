import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  publicDir: 'static',
  plugins: [react()],
  server: { fs: { deny: ['.env', '.env.*', '**/*.{crt,pem}', '**/.git/**', '**/data/**', '**/server/**', '**/configs/**', '**/scripts/**', '**/evidence/**'] } },
});
