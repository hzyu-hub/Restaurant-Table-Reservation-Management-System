import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type HtmlTagDescriptor, type Plugin } from 'vite';

const API_TARGET = process.env.API_TARGET ?? 'http://localhost:4000';

function apiPreconnectPlugin(apiBaseUrl: string | undefined): Plugin {
  let origin: string | null = null;
  if (typeof apiBaseUrl === 'string' && apiBaseUrl.trim().length > 0) {
    try {
      const parsed = new URL(apiBaseUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origin = parsed.origin;
      }
    } catch {
      origin = null;
    }
  }
  return {
    name: 'api-preconnect',
    transformIndexHtml(): HtmlTagDescriptor[] {
      if (origin === null) return [];
      return [
        { tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: true }, injectTo: 'head-prepend' },
        { tag: 'link', attrs: { rel: 'dns-prefetch', href: origin }, injectTo: 'head-prepend' },
      ];
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const apiBaseUrl = env.VITE_API_BASE_URL || process.env.VITE_API_BASE_URL;
  return {
    base: '/Restaurant-Table-Reservation-Management-System/',
    plugins: [react(), apiPreconnectPlugin(apiBaseUrl)],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: API_TARGET,
          changeOrigin: true,
        },
      },
    },
  };
});
