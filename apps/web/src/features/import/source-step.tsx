import { type ImportSource, SPEC_PASTE_MAX_CHARS } from '@specagentify/shared';
import { FileUp, Link2, ClipboardPaste } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Can } from '@/components/can';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { detectSpecFormat, useUploadSpec } from './api';

type Mode = 'upload' | 'url' | 'paste';

const modes: Array<{ id: Mode; label: string; icon: typeof FileUp }> = [
  { id: 'upload', label: 'Upload a file', icon: FileUp },
  { id: 'url', label: 'From a URL', icon: Link2 },
  { id: 'paste', label: 'Paste', icon: ClipboardPaste },
];

export function SourceStep({
  pending,
  onSubmit,
}: {
  pending: boolean;
  onSubmit: (source: ImportSource) => void;
}) {
  const [mode, setMode] = useState<Mode>('upload');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const upload = useUploadSpec();
  const ids = { file: useId(), url: useId(), paste: useId() };
  const detected = detectSpecFormat(text);
  const busy = pending || upload.isPending;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (mode === 'paste') return onSubmit({ kind: 'paste', text });
    if (mode === 'url') return onSubmit({ kind: 'url', url: url.trim() });
    if (!file) return;
    const objectKey = await upload.mutateAsync(file).catch(() => null);
    if (objectKey) onSubmit({ kind: 'upload', objectKey });
  };

  const ready =
    mode === 'upload'
      ? file !== null
      : mode === 'url'
        ? /^https?:\/\/\S+$/.test(url.trim())
        : text.trim().length > 0;

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="space-y-5"
      aria-label="Spec source"
    >
      <div
        role="group"
        aria-label="Where is the spec?"
        className="inline-flex flex-wrap rounded-md border p-0.5"
      >
        {modes.map(({ id, label, icon: Icon }) => (
          <Button
            key={id}
            type="button"
            size="sm"
            variant="ghost"
            aria-pressed={mode === id}
            className={cn(mode === id && 'bg-secondary')}
            onClick={() => setMode(id)}
          >
            <Icon aria-hidden /> {label}
          </Button>
        ))}
      </div>

      {mode === 'upload' && (
        <div className="space-y-2">
          <Label htmlFor={ids.file}>OpenAPI file (JSON or YAML, up to 10 MB)</Label>
          <Input
            id={ids.file}
            type="file"
            accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          {upload.isError && (
            <p role="alert" className="text-sm text-destructive">
              The upload failed. Try again, or paste the spec instead.
            </p>
          )}
        </div>
      )}

      {mode === 'url' && (
        <div className="space-y-2">
          <Label htmlFor={ids.url}>Spec URL</Label>
          <Input
            id={ids.url}
            type="url"
            inputMode="url"
            placeholder="https://api.example.com/openapi.json"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Must be publicly reachable. Private and internal addresses are blocked.
          </p>
        </div>
      )}

      {mode === 'paste' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={ids.paste}>OpenAPI JSON or YAML</Label>
            {detected.format && (
              <span className="text-xs text-muted-foreground" aria-live="polite">
                {detected.format}
                {detected.flavor
                  ? ` · ${detected.flavor}`
                  : ' · not recognised as OpenAPI yet'}
              </span>
            )}
          </div>
          <Textarea
            id={ids.paste}
            rows={14}
            spellCheck={false}
            className="font-mono text-xs"
            maxLength={SPEC_PASTE_MAX_CHARS}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            Large specs (over about 900 KB) must be uploaded as a file.
          </p>
        </div>
      )}

      <Can permission="import:run">
        <Button type="submit" disabled={!ready || busy}>
          {busy ? 'Reading the spec…' : 'Preview changes'}
        </Button>
      </Can>
    </form>
  );
}
