import type { NextConfig } from "next";

/** Cabeçalhos de segurança em todas as páginas e arquivos do painel. */
const securityHeaders = [
  // não abre dentro de outro site (clickjacking)
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // microfone só para gravar áudio no próprio painel; nada de câmera, localização etc.
  { key: 'Permissions-Policy', value: 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: {
    // voltar a uma tela visitada há pouco abre na hora (cache do navegador, 20 s); antes cada troca de tela ia ao servidor
    // e ao banco de novo. As mudanças feitas pela própria pessoa e as atualizações automáticas (router.refresh) limpam esse cache.
    staleTimes: { dynamic: 20, static: 180 },
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // notificações push: o navegador sempre busca a versão atual do service worker
      {
        source: '/sw.js',
        headers: [
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        ],
      },
    ];
  },
};

export default nextConfig;
