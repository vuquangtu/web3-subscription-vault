import { NextRequest, NextResponse } from 'next/server';
import { resolveUpstreamConfig, UpstreamConfigError } from '../../../../../../offchain/src/upstream';

async function proxyRequest(
  req: NextRequest,
  context: { params: { path: string[] } },
) {
  let baseUrl: string;
  let headers: Record<string, string>;
  try {
    ({ baseUrl, headers } = resolveUpstreamConfig(process.env));
  } catch (err) {
    const message =
      err instanceof UpstreamConfigError ? err.message : 'Upstream configuration error';
    return NextResponse.json({ error: message }, { status: 500 });
  }

  const subpath = (context.params.path || []).join('/');
  const search = req.nextUrl.search || '';
  const targetUrl = `${baseUrl}/${subpath}${search}`;

  const reqHeaders: Record<string, string> = { ...headers };
  const contentType = req.headers.get('content-type');
  if (contentType) reqHeaders['content-type'] = contentType;

  const init: RequestInit = {
    method: req.method,
    headers: reqHeaders,
    cache: 'no-store',
  };

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const buf = await req.arrayBuffer();
    if (buf.byteLength > 0) {
      init.body = buf;
    }
  }

  try {
    const upstream = await fetch(targetUrl, init);
    const body = await upstream.arrayBuffer();
    return new NextResponse(body, {
      status: upstream.status,
      headers: {
        'content-type': upstream.headers.get('content-type') || 'application/json',
      },
    });
  } catch {
    return NextResponse.json(
      { error: 'Upstream proxy request failed' },
      { status: 502 },
    );
  }
}

export async function GET(req: NextRequest, context: { params: { path: string[] } }) {
  return proxyRequest(req, context);
}

export async function POST(req: NextRequest, context: { params: { path: string[] } }) {
  return proxyRequest(req, context);
}
