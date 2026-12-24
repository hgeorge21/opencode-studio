import type { MiddlewareHandler } from 'hono';
import type { StudioConfig } from './config.ts';

export interface AuthContext {
  userLogin: string;
  userName: string;
  viaTailscale: boolean;
}

export function createTailscaleAuthMiddleware(config: StudioConfig): MiddlewareHandler {
  return async (c, next) => {
    // Allow public healthcheck and webhook trigger (webhook checks its own bearer token)
    if (
      c.req.path === '/api/health' ||
      c.req.path.startsWith('/api/automations/webhook/')
    ) {
      c.set('actor', 'system');
      await next();
      return;
    }

    const tsLogin = c.req.header('tailscale-user-login')?.trim() || '';
    const tsName = c.req.header('tailscale-user-name')?.trim() || tsLogin;

    if (config.requireTailscaleAuth) {
      if (!tsLogin) {
        return c.json(
          { error: 'Tailscale identity header missing. Access via Tailscale Serve HTTPS.' },
          401
        );
      }
      if (
        config.allowedTailscaleUsers.length > 0 &&
        !config.allowedTailscaleUsers.includes(tsLogin.toLowerCase())
      ) {
        return c.json({ error: `Tailscale user '${tsLogin}' is not authorized.` }, 403);
      }
    }

    c.set('actor', tsLogin || 'local-dev');
    c.set('auth', {
      userLogin: tsLogin || 'local-dev',
      userName: tsName || 'Local Developer',
      viaTailscale: Boolean(tsLogin),
    } satisfies AuthContext);
    await next();
  };
}
