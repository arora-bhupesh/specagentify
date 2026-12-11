import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { roleLabels } from '@specagentify/shared';
import { SecretBoxService } from '../common/crypto/secret-box.service';
import type { AppEnv } from '../config/env';
import { JobHandler, type JobContext } from '../jobs/job-handler.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { EMAIL_SENDER, type EmailSender } from './email-sender';
import { inviteEmailJob } from './invite-email.job';
import { inviteTokenAad, inviteUrl } from './invite-token';
import { publicWebUrl } from './web-url';

/** Workspace and inviter names are user-controlled: quoted and capped. */
function quoted(value: string, max = 80): string {
  const clean = Array.from(value, (ch) => {
    const code = ch.codePointAt(0)!;
    return code < 0x20 || code === 0x7f ? ' ' : ch;
  })
    .join('')
    .trim();
  return `“${clean.length > max ? `${clean.slice(0, max - 1)}…` : clean}”`;
}

@Injectable()
@JobHandler(inviteEmailJob)
export class InviteEmailHandler {
  private readonly logger = new Logger(InviteEmailHandler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly box: SecretBoxService,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender | null,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  async run(ctx: JobContext<{ inviteId: string }>): Promise<{ sent: boolean }> {
    const workspaceId = ctx.operation.workspaceId;
    const invite = await this.prisma.workspaceInvite.findFirst({
      where: { id: ctx.input.inviteId, workspaceId },
      include: { workspace: { select: { name: true, deletedAt: true } } },
    });
    const pending =
      invite &&
      !invite.acceptedAt &&
      !invite.revokedAt &&
      !invite.workspace.deletedAt &&
      invite.expiresAt > new Date();
    if (!this.sender || !pending) return { sent: false };

    let link = '(open the invitation from the SpecAgentify app)';
    if (this.sender.provider === 'resend') {
      // Cleared after a successful send: a retry after success sends nothing.
      if (!invite.tokenSealed) return { sent: false };
      link = inviteUrl(
        publicWebUrl(this.config),
        this.box.open(invite.tokenSealed, inviteTokenAad(invite.id)),
      );
    }
    const inviter = await this.prisma.user.findUnique({
      where: { id: invite.invitedById },
      select: { email: true, displayName: true },
    });
    const who = inviter ? quoted(inviter.displayName ?? inviter.email) : 'Someone';
    await this.sender.send({
      to: invite.email,
      subject: 'You were invited to a SpecAgentify workspace',
      text: [
        `${who} invited you to the workspace ${quoted(invite.workspace.name)} as ${roleLabels[invite.role]}.`,
        '',
        `Accept the invitation (sign in with ${invite.email}):`,
        link,
        '',
        `The link works once and expires on ${invite.expiresAt.toUTCString()}.`,
        'If you did not expect this, ignore this email.',
      ].join('\n'),
    });
    await this.prisma.workspaceInvite.updateMany({
      where: { id: invite.id, workspaceId },
      data: { tokenSealed: null },
    });
    this.logger.log({ event: 'invite.email_sent', inviteId: invite.id });
    return { sent: true };
  }
}
