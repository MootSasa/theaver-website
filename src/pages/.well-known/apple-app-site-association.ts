import type { APIRoute } from 'astro';

export const prerender = false;

export const GET: APIRoute = () => {
  const teamId = (process.env.APPLE_TEAM_ID || '').trim();
  if (!teamId) {
    return new Response('Apple Team ID not configured', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const appId = `${teamId}.app.theaver.messenger`;
  const payload = {
    applinks: {
      details: [
        {
          appIDs: [appId],
          components: [
            { '/': '/@*', comment: 'Handles, posts, and Mini Apps' },
            { '/': '/+*', comment: 'Private chat and community invites' },
            { '/': '/addtheme/*', comment: 'Shared themes' },
            { '/': '/addstickers/*', comment: 'Sticker packs' },
            { '/': '/addemoji/*', comment: 'Custom emoji packs' },
            { '/': '/invoice/*', comment: 'THV invoices' },
            { '/': '/campaign/*', comment: 'Campaigns' },
            { '/': '/qr-login*', comment: 'QR login handoff' },
          ],
        },
      ],
    },
  };

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
