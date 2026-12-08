import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, type ButtonProps } from '@/components/ui/button';

type CopyButtonProps = Omit<ButtonProps, 'onClick'> & {
  value: string;
  /** Accessible name, e.g. "Copy MCP URL". */
  label?: string;
};

/** Copies `value` to the clipboard with visible + announced confirmation. */
export function CopyButton({
  value,
  label = 'Copy',
  variant = 'outline',
  size = 'icon',
  ...props
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      toast.error('Couldn’t copy. Select the text and copy it manually.');
    }
  };

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      aria-label={copied ? 'Copied' : label}
      title={label}
      onClick={() => void copy()}
      {...props}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      {size !== 'icon' && <span>{copied ? 'Copied' : label}</span>}
      <span className="sr-only" aria-live="polite">
        {copied ? 'Copied to clipboard' : ''}
      </span>
    </Button>
  );
}
