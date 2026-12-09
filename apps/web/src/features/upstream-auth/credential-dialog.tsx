import {
  type AuthProfile,
  type CreateAuthProfileInput,
  createAuthProfileSchema,
  type UpdateAuthProfileInput,
} from '@specagentify/shared';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useProject } from '@/features/projects/api';
import { useTools } from '@/features/tools/api';
import { describeError } from '@/lib/error-actions';
import { useCreateCredential, useUpdateCredential } from './api';

type PresetId = 'bearer' | 'header-key' | 'query-key' | 'basic' | 'custom';

const presets: Record<
  PresetId,
  {
    label: string;
    help: string;
    type: CreateAuthProfileInput['type'];
    config: Record<string, string>;
  }
> = {
  bearer: {
    label: 'Bearer token',
    help: 'Sent as "Authorization: Bearer <token>".',
    type: 'BEARER',
    config: { prefix: 'Bearer' },
  },
  'header-key': {
    label: 'API key in a header',
    help: 'Sent in a header such as X-API-Key.',
    type: 'API_KEY',
    config: { in: 'header', name: 'X-API-Key' },
  },
  'query-key': {
    label: 'API key in the URL',
    help: 'Added as a query parameter such as ?api_key=…',
    type: 'API_KEY',
    config: { in: 'query', name: 'api_key' },
  },
  basic: {
    label: 'Basic auth',
    help: 'Username and password, sent as "Authorization: Basic …".',
    type: 'BASIC',
    config: { username: '' },
  },
  custom: {
    label: 'Custom header',
    help: 'Any header name with a secret value.',
    type: 'HEADER',
    config: { headerName: 'X-Auth' },
  },
};

function presetOf(profile: AuthProfile): PresetId {
  if (profile.type === 'BEARER') return 'bearer';
  if (profile.type === 'BASIC') return 'basic';
  if (profile.type === 'HEADER') return 'custom';
  return profile.config.in === 'query' ? 'query-key' : 'header-key';
}

const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Create or edit a credential. The secret is write-only: empty = keep. */
export function CredentialDialog({
  slug,
  profile,
  open,
  onOpenChange,
}: {
  slug: string;
  profile: AuthProfile | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const editing = profile !== null;
  const ids = {
    preset: useId(),
    name: useId(),
    field: useId(),
    secret: useId(),
    env: useId(),
    tool: useId(),
  };
  const [preset, setPreset] = useState<PresetId>(
    profile ? presetOf(profile) : 'bearer',
  );
  const [name, setName] = useState(profile?.name ?? '');
  const [config, setConfig] = useState<Record<string, string>>(
    (profile?.config as Record<string, string>) ?? presets.bearer.config,
  );
  const [secret, setSecret] = useState('');
  const [environmentId, setEnvironmentId] = useState(profile?.environmentId ?? '');
  const [toolId, setToolId] = useState(profile?.toolId ?? '');
  const [errors, setErrors] = useState<string[]>([]);
  const project = useProject(slug);
  const tools = useTools(slug, {});
  const create = useCreateCredential(slug);
  const update = useUpdateCredential(slug);
  const spec = presets[preset];
  const configKey = Object.keys(spec.config).find((key) => key !== 'in')!;
  const fieldLabel =
    {
      prefix: 'Prefix',
      name: spec.config.in === 'query' ? 'Parameter name' : 'Header name',
      username: 'Username',
      headerName: 'Header name',
    }[configKey] ?? configKey;

  const choosePreset = (next: PresetId) => {
    setPreset(next);
    setConfig(presets[next].config);
  };

  const submit = async () => {
    const scope = { environmentId: environmentId || null, toolId: toolId || null };
    try {
      if (profile) {
        const body: UpdateAuthProfileInput = {
          version: profile.version,
          name,
          config,
          ...scope,
          ...(secret ? { secret } : {}),
        };
        await update.mutateAsync({ id: profile.id, body });
        toast.success('Credential saved');
      } else {
        const candidate = { name, type: spec.type, config, secret, ...scope };
        const parsed = createAuthProfileSchema.safeParse(candidate);
        if (!parsed.success) {
          setErrors(parsed.error.issues.map((i) => i.message));
          return;
        }
        await create.mutateAsync(candidate as CreateAuthProfileInput);
        toast.success('Credential added');
      }
      setErrors([]);
      setSecret('');
      onOpenChange(false);
    } catch (error) {
      const described = describeError(error);
      setErrors([described.description ?? described.title]);
    }
  };

  const pending = create.isPending || update.isPending;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {editing ? `Edit ${profile.name}` : 'Add credentials'}
          </DialogTitle>
          <DialogDescription>
            Stored encrypted. Nobody can read the secret back, including you.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor={ids.preset}>Kind</Label>
            <select
              id={ids.preset}
              className={selectClass}
              disabled={editing}
              value={preset}
              onChange={(e) => choosePreset(e.target.value as PresetId)}
            >
              {(Object.keys(presets) as PresetId[]).map((id) => (
                <option key={id} value={id}>
                  {presets[id].label}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">{spec.help}</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.name}>Name</Label>
            <Input
              id={ids.name}
              placeholder="Production key"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.field}>{fieldLabel}</Label>
            <Input
              id={ids.field}
              className="font-mono"
              value={config[configKey] ?? ''}
              onChange={(e) => setConfig({ ...config, [configKey]: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.secret}>
              {preset === 'basic' ? 'Password' : 'Secret'}
            </Label>
            <Input
              id={ids.secret}
              type="password"
              autoComplete="off"
              placeholder={
                editing
                  ? `Leave empty to keep the current secret (${profile.secretHint ?? 'none'})`
                  : ''
              }
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={ids.env}>Environment</Label>
              <select
                id={ids.env}
                className={selectClass}
                value={environmentId}
                onChange={(e) => setEnvironmentId(e.target.value)}
              >
                <option value="">All environments</option>
                {project.data?.environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={ids.tool}>Tool</Label>
              <select
                id={ids.tool}
                className={selectClass}
                value={toolId}
                onChange={(e) => setToolId(e.target.value)}
              >
                <option value="">All tools</option>
                {tools.data?.pages
                  .flatMap((p) => p.items)
                  .map((tool) => (
                    <option key={tool.id} value={tool.id}>
                      {tool.wireName}
                    </option>
                  ))}
              </select>
            </div>
          </div>
          {errors.length > 0 && (
            <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={pending || !name.trim() || (!editing && !secret)}
            onClick={() => void submit()}
          >
            {pending ? 'Saving…' : editing ? 'Save' : 'Add'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
