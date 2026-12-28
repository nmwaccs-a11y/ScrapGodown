import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const backend = fileURLToPath(new URL('../backend', import.meta.url));

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd());
  const demo = (command === 'serve' || env.VITE_DEMO === 'true') &&
    !(env.VITE_SUPABASE_URL && env.VITE_SUPABASE_PUBLISHABLE_KEY);
  return {
    plugins: [react(), tailwind(), {
      name: 'custody-demo-module',
      enforce: 'pre',
      resolveId: source => source === './demo' && !demo ? '\0disabled-custody-demo' : undefined,
      load: id => id === '\0disabled-custody-demo' ? 'export function connectDemo() { throw new Error("Demo is disabled") }' : undefined,
    }],
    // Only the local demo reads these files. Connected builds never touch them.
    resolve: demo ? { alias: { '@backend': backend } } : undefined,
    optimizeDeps: { exclude: ['@electric-sql/pglite'] },
    server: { host: '127.0.0.1', fs: { allow: demo ? ['.', backend] : ['.'] } },
  };
});
