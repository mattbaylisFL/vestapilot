/**
 * OAuth 2.1 for MCP clients: discovery, dynamic client registration, the
 * authorization code flow with PKCE, token exchange and revocation.
 *
 * It exists because AI assistants connect to a remote MCP server this way and
 * no other. The person approving is always the owner: the consent screen is
 * only shown to a browser holding an owner session.
 */

import { AGENT_SCOPE } from '../auth/store.js';
import { bearer, instance, isOwner, json, redirect, sameOrigin } from '../http.js';
import { consentPage, errorPage, oauthParamsFromForm } from '../owner/pages.js';
import type { Env } from '../types.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

export function isOAuthPath(path: string): boolean {
  return path.startsWith('/oauth/') || path.startsWith('/.well-known/oauth-');
}

export function unauthorizedChallenge(origin: string): Record<string, string> {
  return {
    'www-authenticate': `Bearer realm="vestapilot", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
  };
}

export async function handleOAuth(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const origin = url.origin;

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (path.startsWith('/.well-known/oauth-protected-resource')) {
    return json(
      {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: [AGENT_SCOPE],
        bearer_methods_supported: ['header'],
        resource_documentation: `${origin}/skill.md`,
      },
      200,
      CORS,
    );
  }

  if (path.startsWith('/.well-known/oauth-authorization-server')) {
    return json(
      {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [AGENT_SCOPE],
        service_documentation: `${origin}/skill.md`,
      },
      200,
      CORS,
    );
  }

  switch (path) {
    case '/oauth/register':
      return handleRegister(request, env);
    case '/oauth/token':
      return handleToken(request, env);
    case '/oauth/revoke':
      return handleRevoke(request, env);
    case '/oauth/authorize':
      return handleAuthorize(request, env, url);
    case '/oauth/approve':
    case '/oauth/deny':
      return handleDecision(request, env, path === '/oauth/approve');
    default:
      return json({ error: 'not_found' }, 404, CORS);
  }
}

async function handleRegister(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405, CORS);

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await instance(env).registerClient(body);
  if ('error' in result) {
    return json({ error: result.error, error_description: result.description }, 400, CORS);
  }

  return json(
    {
      client_id: result.clientId,
      client_name: result.clientName,
      redirect_uris: result.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      client_id_issued_at: Math.floor(Date.now() / 1000),
    },
    201,
    CORS,
  );
}

interface AuthRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
}

/**
 * Check an authorization request before showing or acting on it.
 *
 * Nothing is ever redirected to a `redirect_uri` that has not passed this:
 * a failure here is shown as a page, never sent on to the address in question.
 */
async function validate(env: Env, params: URLSearchParams): Promise<AuthRequest | Response> {
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const codeChallenge = params.get('code_challenge') ?? '';

  const client = await instance(env).getClient(clientId);
  if (!client) return errorPage('Unknown application', 'That client is not registered with this VestaPilot.');
  if (!client.redirectUris.includes(redirectUri)) {
    return errorPage(
      'Invalid redirect',
      'That redirect address is not registered for this application. Nothing was authorized.',
    );
  }
  if (params.get('response_type') !== 'code') {
    return errorPage('Unsupported request', 'Only the authorization code flow is supported.');
  }
  if (params.get('code_challenge_method') !== 'S256' || codeChallenge.length === 0) {
    return errorPage('PKCE required', 'This server requires PKCE with S256.');
  }

  return { clientId, clientName: client.clientName, redirectUri, codeChallenge };
}

async function handleAuthorize(request: Request, env: Env, url: URL): Promise<Response> {
  const validated = await validate(env, url.searchParams);
  if (validated instanceof Response) return validated;

  const status = await instance(env).status();
  if (!status.claimed) return redirect('/setup');
  if (!(await isOwner(request, env))) {
    return redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  if (!status.connected) {
    return errorPage(
      'Connect your board first',
      'No Vestaboard is connected to this VestaPilot yet. Connect one on the owner page, then add the assistant again.',
    );
  }

  return consentPage(url.searchParams, validated.clientName, validated.redirectUri);
}

async function handleDecision(request: Request, env: Env, approved: boolean): Promise<Response> {
  if (request.method !== 'POST' || !sameOrigin(request)) {
    return errorPage('Request refused', 'That request did not come from this VestaPilot.', 403);
  }
  if (!(await isOwner(request, env))) return redirect('/login');

  const params = oauthParamsFromForm(await request.formData());
  const validated = await validate(env, params);
  if (validated instanceof Response) return validated;

  const target = new URL(validated.redirectUri);
  if (approved) {
    const code = await instance(env).approve({
      clientId: validated.clientId,
      redirectUri: validated.redirectUri,
      codeChallenge: validated.codeChallenge,
    });
    target.searchParams.set('code', code);
  } else {
    target.searchParams.set('error', 'access_denied');
    target.searchParams.set('error_description', 'The owner declined the request.');
  }
  const state = params.get('state');
  if (state) target.searchParams.set('state', state);

  return new Response(null, { status: 302, headers: { location: target.toString(), 'cache-control': 'no-store' } });
}

async function handleToken(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405, CORS);

  const form = await request.formData().catch(() => null);
  if (!form) return json({ error: 'invalid_request', error_description: 'Expected a form body.' }, 400, CORS);
  if (String(form.get('grant_type') ?? '') !== 'authorization_code') {
    return json({ error: 'unsupported_grant_type' }, 400, CORS);
  }

  const result = await instance(env).exchangeCode({
    code: String(form.get('code') ?? ''),
    clientId: String(form.get('client_id') ?? ''),
    redirectUri: String(form.get('redirect_uri') ?? ''),
    codeVerifier: String(form.get('code_verifier') ?? ''),
  });
  if ('error' in result) {
    return json({ error: result.error, error_description: result.description }, 400, CORS);
  }

  // No expiry and no refresh token: access lasts until the owner revokes it,
  // which is the control a person with one board on one wall actually uses.
  return json({ access_token: result.accessToken, token_type: 'Bearer', scope: AGENT_SCOPE }, 200, CORS);
}

async function handleRevoke(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405, CORS);
  const form = await request.formData().catch(() => null);
  const token = String(form?.get('token') ?? bearer(request) ?? '');
  if (token.length > 0) await instance(env).revokeToken(token);
  // RFC 7009: the answer is 200 whether or not the token existed.
  return new Response(null, { status: 200, headers: CORS });
}
