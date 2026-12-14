import { type OAuthGrant, oauthConfigSchema } from '@specagentify/shared';
import { Copy } from 'lucide-react';
import { useId } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useOAuthRedirectUri } from './api';

/** The OAuth settings as typed: lists are text until submitted. */
export type OAuthForm = {
  grant: OAuthGrant;
  tokenUrl: string;
  authorizationUrl: string;
  clientId: string;
  scopes: string;
  audience: string;
  tokenEndpointAuth: 'client_secret_basic' | 'client_secret_post';
  prefix: string;
  extraParams: string;
};

export function oauthFormFrom(config: Record<string, unknown> | null): OAuthForm {
  const c = (config ?? {}) as Partial<{
    grant: OAuthGrant;
    tokenUrl: string;
    authorizationUrl: string;
    clientId: string;
    scopes: string[];
    audience: string;
    tokenEndpointAuth: OAuthForm['tokenEndpointAuth'];
    prefix: string;
    extraParams: Record<string, string>;
  }>;
  return {
    grant: c.grant ?? 'client_credentials',
    tokenUrl: c.tokenUrl ?? '',
    authorizationUrl: c.authorizationUrl ?? '',
    clientId: c.clientId ?? '',
    scopes: (c.scopes ?? []).join(' '),
    audience: c.audience ?? '',
    tokenEndpointAuth: c.tokenEndpointAuth ?? 'client_secret_basic',
    prefix: c.prefix ?? 'Bearer',
    extraParams: Object.entries(c.extraParams ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join('\n'),
  };
}

/** Builds the config the API expects, or the problems to show. */
export function oauthConfigFrom(
  form: OAuthForm,
): { ok: true; config: Record<string, unknown> } | { ok: false; errors: string[] } {
  const extraParams: Record<string, string> = {};
  for (const line of form.extraParams.split('\n')) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    if (at <= 0) return { ok: false, errors: [`Write extra parameters as name=value`] };
    extraParams[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const parsed = oauthConfigSchema.safeParse({
    grant: form.grant,
    tokenUrl: form.tokenUrl.trim(),
    ...(form.grant === 'authorization_code'
      ? { authorizationUrl: form.authorizationUrl.trim() }
      : {}),
    clientId: form.clientId.trim(),
    scopes: form.scopes.split(/\s+/).filter(Boolean),
    ...(form.audience.trim() ? { audience: form.audience.trim() } : {}),
    extraParams,
    tokenEndpointAuth: form.tokenEndpointAuth,
    prefix: form.prefix.trim() || 'Bearer',
  });
  return parsed.success
    ? { ok: true, config: parsed.data }
    : { ok: false, errors: parsed.error.issues.map((issue) => issue.message) };
}

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function OAuthFields({
  form,
  onChange,
  editing,
}: {
  form: OAuthForm;
  onChange: (form: OAuthForm) => void;
  editing: boolean;
}) {
  const ids = {
    grant: useId(),
    token: useId(),
    authorize: useId(),
    client: useId(),
    scopes: useId(),
    redirect: useId(),
    audience: useId(),
    auth: useId(),
    prefix: useId(),
    extra: useId(),
  };
  const code = form.grant === 'authorization_code';
  const redirectUri = useOAuthRedirectUri(code);
  const set = (patch: Partial<OAuthForm>) => onChange({ ...form, ...patch });

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Label htmlFor={ids.grant}>How SpecAgentify gets tokens</Label>
        <select
          id={ids.grant}
          className={selectClass}
          disabled={editing}
          value={form.grant}
          onChange={(e) => set({ grant: e.target.value as OAuthGrant })}
        >
          <option value="client_credentials">
            Client credentials (machine to machine)
          </option>
          <option value="authorization_code">Sign in with the provider</option>
        </select>
        <p className="text-xs text-muted-foreground">
          {code
            ? 'Someone signs in once; tokens refresh automatically after that.'
            : 'Tokens are fetched with the client ID and secret when calls need them.'}
        </p>
      </div>
      {code && (
        <div className="space-y-1">
          <Label htmlFor={ids.authorize}>Authorization URL</Label>
          <Input
            id={ids.authorize}
            className="font-mono"
            placeholder="https://auth.example.com/oauth/authorize"
            value={form.authorizationUrl}
            onChange={(e) => set({ authorizationUrl: e.target.value })}
          />
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor={ids.token}>Token URL</Label>
        <Input
          id={ids.token}
          className="font-mono"
          placeholder="https://auth.example.com/oauth/token"
          value={form.tokenUrl}
          onChange={(e) => set({ tokenUrl: e.target.value })}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={ids.client}>Client ID</Label>
          <Input
            id={ids.client}
            className="font-mono"
            value={form.clientId}
            onChange={(e) => set({ clientId: e.target.value })}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={ids.scopes}>Scopes</Label>
          <Input
            id={ids.scopes}
            className="font-mono"
            placeholder="read write"
            value={form.scopes}
            onChange={(e) => set({ scopes: e.target.value })}
          />
        </div>
      </div>
      {code && (
        <div className="space-y-1">
          <Label htmlFor={ids.redirect}>
            Redirect URI to register with the provider
          </Label>
          <div className="flex gap-2">
            <Input
              id={ids.redirect}
              readOnly
              className="font-mono"
              value={redirectUri.data ?? ''}
              placeholder={
                redirectUri.isError ? 'Couldn’t load the redirect URI' : 'Loading…'
              }
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Copy redirect URI"
              disabled={!redirectUri.data}
              onClick={() =>
                void navigator.clipboard
                  .writeText(redirectUri.data!)
                  .then(() => toast.success('Redirect URI copied'))
              }
            >
              <Copy aria-hidden />
            </Button>
          </div>
        </div>
      )}
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
        <div className="mt-3 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={ids.auth}>Client authentication</Label>
              <select
                id={ids.auth}
                className={selectClass}
                value={form.tokenEndpointAuth}
                onChange={(e) =>
                  set({
                    tokenEndpointAuth: e.target.value as OAuthForm['tokenEndpointAuth'],
                  })
                }
              >
                <option value="client_secret_basic">HTTP Basic header</option>
                <option value="client_secret_post">In the request body</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={ids.prefix}>Authorization prefix</Label>
              <Input
                id={ids.prefix}
                className="font-mono"
                value={form.prefix}
                onChange={(e) => set({ prefix: e.target.value })}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.audience}>Audience</Label>
            <Input
              id={ids.audience}
              className="font-mono"
              placeholder="Only if the provider asks for one"
              value={form.audience}
              onChange={(e) => set({ audience: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.extra}>Extra parameters</Label>
            <Textarea
              id={ids.extra}
              className="font-mono"
              rows={2}
              placeholder="resource=https://api.example.com"
              value={form.extraParams}
              onChange={(e) => set({ extraParams: e.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              One name=value per line, sent with sign-ins and token requests.
            </p>
          </div>
        </div>
      </details>
    </div>
  );
}
