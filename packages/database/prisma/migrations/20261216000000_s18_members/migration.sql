-- S18: team members, invitations, account security and audit UI.

-- AlterEnum
ALTER TYPE "OperationType" ADD VALUE 'EMAIL_DELIVERY';

-- CreateTable
CREATE TABLE "WorkspaceInvite" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "emailNormalized" TEXT NOT NULL,
    "role" "WorkspaceRole" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenSealed" TEXT,
    "invitedById" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceInvite_tokenHash_key" ON "WorkspaceInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_workspaceId_emailNormalized_idx" ON "WorkspaceInvite"("workspaceId", "emailNormalized");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_invitedById_createdAt_idx" ON "WorkspaceInvite"("invitedById", "createdAt");

-- One open invite per address per workspace (hand-written, partial).
CREATE UNIQUE INDEX "WorkspaceInvite_open_email_key" ON "WorkspaceInvite"("workspaceId", "emailNormalized")
    WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL;

-- Addresses are stored lower-case.
ALTER TABLE "WorkspaceInvite" ADD CONSTRAINT "WorkspaceInvite_emailNormalized_check"
    CHECK ("emailNormalized" = lower("emailNormalized"));

-- AddForeignKey
ALTER TABLE "WorkspaceInvite" ADD CONSTRAINT "WorkspaceInvite_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
