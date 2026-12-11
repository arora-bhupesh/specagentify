import {
  type MemberView,
  removalBlocker,
  roleChangeBlocker,
  roleLabels,
  type WorkspaceRole,
  workspaceRoles,
} from '@specagentify/shared';
import { Users } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Can } from '@/components/can';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { usePermission, useWorkspace } from '@/features/workspaces/workspace-context';
import { describeError } from '@/lib/error-actions';
import { formatDateTime, formatRelative } from '@/lib/format';
import {
  useChangeRole,
  useInvites,
  useMembers,
  useRemoveMember,
  useRevokeInvite,
} from './api';
import { InviteDialog, selectClass } from './invite-dialog';

const blockerText = {
  FORBIDDEN: 'Only owners can change owners or make someone an owner.',
  LAST_OWNER: 'A workspace needs at least one owner. Make someone else an owner first.',
} as const;

function showError(error: unknown) {
  const described = describeError(error);
  toast.error(described.title, { description: described.description });
}

type Pending =
  | { kind: 'remove'; member: MemberView }
  | { kind: 'leave'; member: MemberView }
  | { kind: 'owner'; member: MemberView };

export function MembersPage() {
  const { workspace, workspaces, switchWorkspace } = useWorkspace();
  const canManage = usePermission('members:manage');
  const members = useMembers();
  const invites = useInvites(canManage && !workspace.personal);
  const changeRole = useChangeRole();
  const remove = useRemoveMember();
  const revoke = useRevokeInvite();
  const navigate = useNavigate();
  const [inviting, setInviting] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  const items = members.data?.items ?? [];
  const ownerCount = items.filter((m) => m.role === 'OWNER').length;
  const actor = workspace.role;

  const setRole = async (member: MemberView, role: WorkspaceRole) => {
    try {
      await changeRole.mutateAsync({ userId: member.userId, role });
      toast.success(`${member.email} is now ${roleLabels[role].toLowerCase()}`);
    } catch (error) {
      showError(error);
    }
  };

  const confirm = async () => {
    if (!pending) return;
    try {
      if (pending.kind === 'owner') {
        await setRole(pending.member, 'OWNER');
      } else {
        await remove.mutateAsync(pending.member.userId);
        if (pending.kind === 'leave') {
          toast.success(`You left ${workspace.name}`);
          const personal = workspaces.find((w) => w.personal && w.id !== workspace.id);
          if (personal) switchWorkspace(personal.id);
          navigate('/');
        } else {
          toast.success(`${pending.member.email} was removed`, {
            description: 'Their API keys and invites in this workspace were revoked.',
          });
        }
      }
      setPending(null);
    } catch (error) {
      showError(error);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Members"
        description="Who can use this workspace, and what they can do."
        actions={
          !workspace.personal && (
            <Can permission="members:manage">
              <Button onClick={() => setInviting(true)}>Invite</Button>
            </Can>
          )
        }
      />
      {workspace.personal && (
        <EmptyState
          icon={Users}
          title="Personal workspaces are just for you"
          description="Create a team workspace from the workspace menu to invite people."
        />
      )}

      <Card className="max-w-4xl">
        <CardHeader>
          <CardTitle as="h2" className="text-base">
            People
          </CardTitle>
        </CardHeader>
        <CardContent>
          {members.isPending ? (
            <div role="status" aria-label="Loading members" className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : members.isError ? (
            <ErrorState error={members.error} onRetry={() => void members.refetch()} />
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 font-medium">Member</th>
                  <th className="py-2 font-medium">Role</th>
                  <th className="hidden py-2 font-medium sm:table-cell">Joined</th>
                  <th className="py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((member) => {
                  const options = workspaceRoles.filter(
                    (next) =>
                      next === member.role ||
                      roleChangeBlocker({
                        actor,
                        target: member.role,
                        next,
                        ownerCount,
                      }) === null,
                  );
                  const fixedReason = !canManage
                    ? null
                    : options.length <= 1
                      ? blockerText[
                          roleChangeBlocker({
                            actor,
                            target: member.role,
                            next: member.role === 'OWNER' ? 'ADMIN' : 'OWNER',
                            ownerCount,
                          }) ?? 'FORBIDDEN'
                        ]
                      : null;
                  const removeBlocker = removalBlocker({
                    actor,
                    target: member.role,
                    ownerCount,
                    self: member.you,
                  });
                  return (
                    <tr key={member.userId} className="border-t">
                      <td className="py-2 pr-2">
                        <div className="font-medium">
                          {member.displayName ?? member.email}
                          {member.you && (
                            <Badge variant="secondary" className="ml-2">
                              You
                            </Badge>
                          )}
                        </div>
                        {member.displayName && (
                          <div className="text-muted-foreground">{member.email}</div>
                        )}
                      </td>
                      <td className="py-2 pr-2">
                        {canManage && !workspace.personal && options.length > 1 ? (
                          <select
                            className={`${selectClass} max-w-36`}
                            aria-label={`Role of ${member.email}`}
                            value={member.role}
                            disabled={changeRole.isPending}
                            onChange={(event) => {
                              const next = event.target.value as WorkspaceRole;
                              if (next === 'OWNER')
                                setPending({ kind: 'owner', member });
                              else void setRole(member, next);
                            }}
                          >
                            {options.map((role) => (
                              <option key={role} value={role}>
                                {roleLabels[role]}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span title={fixedReason ?? undefined}>
                            {roleLabels[member.role]}
                          </span>
                        )}
                      </td>
                      <td className="hidden py-2 pr-2 text-muted-foreground sm:table-cell">
                        <time
                          dateTime={member.joinedAt}
                          title={formatDateTime(member.joinedAt)}
                        >
                          {formatRelative(member.joinedAt)}
                        </time>
                      </td>
                      <td className="py-2 text-right">
                        {workspace.personal ? null : member.you ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-disabled={removeBlocker !== null}
                            title={
                              removeBlocker ? blockerText[removeBlocker] : undefined
                            }
                            onClick={() => {
                              if (removeBlocker) return;
                              setPending({ kind: 'leave', member });
                            }}
                          >
                            Leave
                          </Button>
                        ) : (
                          canManage && (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-disabled={removeBlocker !== null}
                              title={
                                removeBlocker ? blockerText[removeBlocker] : undefined
                              }
                              aria-label={`Remove ${member.email}`}
                              onClick={() => {
                                if (removeBlocker) return;
                                setPending({ kind: 'remove', member });
                              }}
                            >
                              Remove
                            </Button>
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {canManage && !workspace.personal && (
        <Card className="max-w-4xl">
          <CardHeader>
            <CardTitle as="h2" className="text-base">
              Pending invites
            </CardTitle>
          </CardHeader>
          <CardContent>
            {invites.isPending ? (
              <div role="status" aria-label="Loading invites">
                <Skeleton className="h-10 w-full" />
              </div>
            ) : invites.isError ? (
              <ErrorState
                error={invites.error}
                onRetry={() => void invites.refetch()}
              />
            ) : invites.data.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">No pending invites.</p>
            ) : (
              <ul className="divide-y text-sm">
                {invites.data.items.map((invite) => (
                  <li
                    key={invite.id}
                    className="flex items-center justify-between gap-2 py-2"
                  >
                    <div>
                      <div className="font-medium">{invite.email}</div>
                      <div className="text-muted-foreground">
                        {roleLabels[invite.role]} · expires{' '}
                        {formatRelative(invite.expiresAt)}
                        {invite.invitedByEmail &&
                          ` · invited by ${invite.invitedByEmail}`}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Revoke invite for ${invite.email}`}
                      onClick={() =>
                        revoke.mutate(invite.id, {
                          onSuccess: () => toast.success('Invite revoked'),
                          onError: showError,
                        })
                      }
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      <InviteDialog open={inviting} onOpenChange={setInviting} />
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        title={
          pending?.kind === 'owner'
            ? `Make ${pending.member.email} an owner?`
            : pending?.kind === 'leave'
              ? `Leave ${workspace.name}?`
              : `Remove ${pending?.member.email ?? ''}?`
        }
        description={
          pending?.kind === 'owner'
            ? 'Owners can change workspace settings, require MFA, and delete the workspace. You stay an owner; you can step down afterwards.'
            : pending?.kind === 'leave'
              ? 'You lose access right away. API keys you created here are revoked.'
              : 'They lose access on their next request. Their API keys and pending invites in this workspace are revoked.'
        }
        confirmLabel={
          pending?.kind === 'owner'
            ? 'Make owner'
            : pending?.kind === 'leave'
              ? 'Leave'
              : 'Remove'
        }
        destructive={pending?.kind !== 'owner'}
        pending={remove.isPending || changeRole.isPending}
        onConfirm={confirm}
      />
    </div>
  );
}
