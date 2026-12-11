import { zodResolver } from '@hookform/resolvers/zod';
import {
  canInviteRole,
  type CreateInviteInput,
  createInviteSchema,
  type InviteCreated,
  roleLabels,
  type WorkspaceRole,
  workspaceRoles,
} from '@specagentify/shared';
import { useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { CopyButton } from '@/components/copy-button';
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
import { useWorkspace } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { applyServerFieldErrors } from '@/lib/form-errors';
import { useCreateInvite } from './api';

export const selectClass =
  'h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

/** Invite by email; afterwards shows the one-time link to share. */
export function InviteDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { workspace } = useWorkspace();
  const create = useCreateInvite();
  const [created, setCreated] = useState<InviteCreated | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const emailId = useId();
  const roleId = useId();
  const roles = workspaceRoles.filter((role) => canInviteRole(workspace.role, role));
  const form = useForm<CreateInviteInput>({
    resolver: zodResolver(createInviteSchema),
    defaultValues: { email: '', role: 'EDITOR' },
  });

  const close = (next: boolean) => {
    if (!next) {
      setCreated(null);
      setFormError(null);
      form.reset();
    }
    onOpenChange(next);
  };

  const onSubmit = form.handleSubmit(async (input) => {
    setFormError(null);
    try {
      setCreated(await create.mutateAsync(input));
    } catch (error) {
      if (
        !applyServerFieldErrors(error, form.setError, { email: 'email', role: 'role' })
      ) {
        const described = describeError(error);
        setFormError(
          described.description
            ? `${described.title}. ${described.description}`
            : described.title,
        );
      }
    }
  });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{created ? 'Invite created' : 'Invite a teammate'}</DialogTitle>
          <DialogDescription>
            {created
              ? created.emailed
                ? `We emailed ${created.invite.email}. You can also share the link yourself.`
                : `Email isn’t set up here, so share this link with ${created.invite.email} yourself.`
              : 'They join when they open the link and sign in with this email address.'}
          </DialogDescription>
        </DialogHeader>
        {created ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Input
                readOnly
                value={created.inviteUrl}
                aria-label="Invite link"
                className="font-mono text-xs"
              />
              <CopyButton value={created.inviteUrl} label="Copy invite link" />
            </div>
            <p className="text-sm text-muted-foreground">
              The link works once, only for {created.invite.email}, and expires in 7
              days. It isn’t shown again.
            </p>
            <DialogFooter>
              <Button onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={onSubmit} noValidate>
            <div className="space-y-2">
              <Label htmlFor={emailId}>Email</Label>
              <Input
                id={emailId}
                type="email"
                autoComplete="off"
                aria-invalid={Boolean(form.formState.errors.email)}
                {...form.register('email')}
              />
              {form.formState.errors.email && (
                <p className="text-sm text-destructive">
                  {form.formState.errors.email.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor={roleId}>Role</Label>
              <select id={roleId} className={selectClass} {...form.register('role')}>
                {roles.map((role: WorkspaceRole) => (
                  <option key={role} value={role}>
                    {roleLabels[role]}
                  </option>
                ))}
              </select>
            </div>
            {formError && (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? 'Inviting…' : 'Create invite'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
