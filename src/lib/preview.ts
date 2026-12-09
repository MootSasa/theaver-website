export type PreviewKind =
  | 'handle'
  | 'post'
  | 'invite'
  | 'theme'
  | 'sticker'
  | 'emoji'
  | 'invoice'
  | 'campaign'
  | 'qr_login';

export interface PublicPreviewData {
  ok: boolean;
  kind: PreviewKind;
  entity_type: string;
  title: string;
  username: string;
  description: string;
  avatar_url: string;
  member_count?: number;
  is_verified?: boolean;
  requires_approval?: boolean;
  post_id?: string;
  post_text?: string;
  post_date?: string;
  post_views?: number;
  item_count?: number;
  amount_label?: string;
  deep_link: string;
  web_url: string;
}

export type PreviewFetchResult =
  | { status: 'ok'; data: PublicPreviewData }
  | { status: 'gone' | 'not_found' | 'error'; message: string };

function internalApiBase(): string {
  return (
    process.env.INTERNAL_API_URL ||
    process.env.PUBLIC_API_URL ||
    'http://backend:8080'
  ).replace(/\/+$/, '');
}

export function publicWebAppBase(): string {
  return (
    process.env.PUBLIC_WEB_APP_URL ||
    'https://app.theaver.app'
  ).replace(/\/+$/, '');
}

export async function fetchPublicResolve(
  kind: Exclude<PreviewKind, 'qr_login'>,
  target: string,
  opts?: { sub?: string },
): Promise<PreviewFetchResult> {
  const cleanTarget = target.trim();
  if (!cleanTarget) {
    return { status: 'not_found', message: 'Empty target' };
  }

  const base = internalApiBase();
  let endpoint: string;
  if (kind === 'post') {
    const sub = (opts?.sub || '').trim();
    if (!sub) {
      return { status: 'not_found', message: 'Missing post ID' };
    }
    endpoint = `${base}/api/public/resolve/post/${encodeURIComponent(cleanTarget)}/${encodeURIComponent(sub)}`;
  } else {
    endpoint = `${base}/api/public/resolve/${kind}/${encodeURIComponent(cleanTarget)}`;
  }

  try {
    const resp = await fetch(endpoint, {
      signal: AbortSignal.timeout(2500),
      headers: { Accept: 'application/json' },
    });

    if (resp.status === 410) {
      return { status: 'gone', message: 'Invite link has expired or been revoked' };
    }
    if (resp.status === 404 || resp.status === 400) {
      return { status: 'not_found', message: 'Target not found' };
    }
    if (!resp.ok) {
      return { status: 'error', message: `Backend returned HTTP ${resp.status}` };
    }

    const data = (await resp.json()) as PublicPreviewData;
    if (!data || !data.ok) {
      return { status: 'not_found', message: 'Not found' };
    }
    return { status: 'ok', data };
  } catch {
    return { status: 'error', message: 'Backend unreachable' };
  }
}

export function appendQueryParams(
  rawUrl: string,
  incomingUrl: URL,
  allowedKeys: string[],
): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of allowedKeys) {
      const val = incomingUrl.searchParams.get(key);
      if (val !== null && val.trim() !== '') {
        parsed.searchParams.set(key, val.trim());
      } else if (incomingUrl.searchParams.has(key)) {
        parsed.searchParams.set(key, '');
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function detectRequestLocale(request: Request): 'en' | 'ru' {
  const url = new URL(request.url);
  const queryLang = url.searchParams.get('lang')?.toLowerCase();
  if (queryLang === 'ru') return 'ru';
  if (queryLang === 'en') return 'en';
  const accept = request.headers.get('accept-language')?.toLowerCase() || '';
  if (accept.includes('ru')) return 'ru';
  return 'en';
}
