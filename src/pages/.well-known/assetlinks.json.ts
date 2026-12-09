import type { APIRoute } from 'astro';

export const prerender = false;

const DEFAULT_RELEASE_SHA256 =
  '9A:5E:8C:76:54:FE:40:22:4C:2B:4E:2B:69:AE:F5:20:F7:52:57:FB:F0:3B:2D:7F:75:2E:49:09:D8:1D:50:49';

export const GET: APIRoute = () => {
  const raw = (process.env.ANDROID_SHA256_CERT_FINGERPRINTS || '').trim();
  const fingerprints = raw
    ? raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [DEFAULT_RELEASE_SHA256];

  const payload = [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'app.theaver.messenger',
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ];

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
