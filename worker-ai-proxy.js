// =========================================================================
// LORE FORGE 전용 AI API 중계 Worker (기존 위젯/이미지 워커와 완전 분리용)
// - Cloudflare 대시보드에서 새 Worker(예: lore-forge-ai)를 만들어 이 코드만 붙여넣어 배포하세요.
// - API 키는 이 워커에 저장하지 않습니다. 브라우저가 보낸 요청을 허용된 AI 도메인으로만 전달합니다.
// - 선택 보안: Cloudflare Worker 설정 > Variables and Secrets에 PROXY_SECRET 을 추가하면
//   LORE FORGE의 [워커 비밀번호 헤더]와 일치하는 요청만 통과합니다.
// =========================================================================

const ALLOWED_ORIGINS = new Set([
  'https://yuki0117-s2.github.io',
  'http://127.0.0.1:47837',
]);

const ALLOWED_HOSTS = new Set([
  'ai-gateway.vercel.sh',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'api.openai.com',
  'api.anthropic.com',
]);

const BLOCKED_REQ_HEADERS = new Set([
  'host',
  'origin',
  'cookie',
  'connection',
  'content-length',
  'transfer-encoding',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'x-forwarded-for',
  'x-lf-proxy-key',
]);

function corsHeaders(origin) {
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-LF-Proxy-Key',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
  }
  return h;
}

function jsonResponse(obj, status, origin) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(origin),
    },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';

    if (request.method === 'OPTIONS') {
      if (!ALLOWED_ORIGINS.has(origin)) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method === 'GET') {
      return jsonResponse({ ok: true, service: 'lore-forge-ai-proxy' }, 200, origin);
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'POST 요청만 지원합니다.' }, 405, origin);
    }

    if (!ALLOWED_ORIGINS.has(origin)) {
      return jsonResponse({ error: '허용되지 않은 출처(Origin)입니다.' }, 403, origin);
    }

    const expectedSecret = (env && env.PROXY_SECRET ? String(env.PROXY_SECRET) : '').trim();
    if (expectedSecret) {
      const gotSecret = (request.headers.get('X-LF-Proxy-Key') || '').trim();
      if (gotSecret !== expectedSecret) {
        return jsonResponse({ error: '워커 비밀번호(X-LF-Proxy-Key)가 일치하지 않습니다.' }, 401, origin);
      }
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse({ error: 'JSON 요청 형식이 올바르지 않습니다.' }, 400, origin);
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse({ error: 'JSON 객체 형식의 요청이 필요합니다.' }, 400, origin);
    }

    let target;
    try {
      target = new URL(String(payload.url || ''));
    } catch {
      return jsonResponse({ error: '올바른 대상 API URL이 아닙니다.' }, 400, origin);
    }

    if (target.protocol !== 'https:' || !ALLOWED_HOSTS.has(target.hostname.toLowerCase())) {
      return jsonResponse({ error: '허용되지 않은 AI API 도메인입니다: ' + target.hostname }, 403, origin);
    }

    const method = String(payload.method || 'POST').toUpperCase();
    if (method !== 'GET' && method !== 'POST') {
      return jsonResponse({ error: 'GET 또는 POST만 허용됩니다.' }, 405, origin);
    }

    const outHeaders = new Headers();
    if (payload.headers && typeof payload.headers === 'object') {
      for (const [k, v] of Object.entries(payload.headers)) {
        if (!k || BLOCKED_REQ_HEADERS.has(k.toLowerCase()) || v === undefined || v === null) continue;
        outHeaders.set(k, String(v));
      }
    }

    try {
      const upstream = await fetch(target.toString(), {
        method,
        headers: outHeaders,
        body: method === 'GET'
          ? undefined
          : (typeof payload.body === 'string'
              ? payload.body
              : (payload.body !== undefined ? JSON.stringify(payload.body) : undefined)),
        redirect: 'error',
      });

      const ct = upstream.headers.get('content-type') || 'application/json; charset=utf-8';
      const isNullBody = upstream.status === 101 || upstream.status === 204 || upstream.status === 205 || upstream.status === 304;
      const bodyBuf = isNullBody ? null : await upstream.arrayBuffer();
      const respHeaders = { ...corsHeaders(origin) };
      if (!isNullBody) respHeaders['Content-Type'] = ct;
      return new Response(bodyBuf, {
        status: upstream.status,
        headers: respHeaders,
      });
    } catch (e) {
      return jsonResponse(
        { error: 'AI 서버 요청 실패: ' + (e && e.message ? e.message : String(e)) },
        502,
        origin
      );
    }
  },
};
