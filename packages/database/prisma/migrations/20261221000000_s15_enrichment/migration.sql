-- S15: AI suggestions and the mark of the last AI pass over a tool.
-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'STALE');

-- AlterTable
ALTER TABLE "Tool" ADD COLUMN     "enrichedWith" VARCHAR(120);

-- CreateTable
CREATE TABLE "EnrichmentProposal" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "toolId" UUID NOT NULL,
    "field" VARCHAR(200) NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "status" "ProposalStatus" NOT NULL DEFAULT 'PENDING',
    "scoreGain" INTEGER NOT NULL DEFAULT 0,
    "model" VARCHAR(100) NOT NULL,
    "operationId" UUID,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EnrichmentProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EnrichmentProposal_workspaceId_idx" ON "EnrichmentProposal"("workspaceId");

-- CreateIndex
CREATE INDEX "EnrichmentProposal_projectId_status_createdAt_id_idx" ON "EnrichmentProposal"("projectId", "status", "createdAt", "id");

-- CreateIndex
CREATE INDEX "EnrichmentProposal_toolId_status_idx" ON "EnrichmentProposal"("toolId", "status");

-- AddForeignKey
ALTER TABLE "EnrichmentProposal" ADD CONSTRAINT "EnrichmentProposal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EnrichmentProposal" ADD CONSTRAINT "EnrichmentProposal_toolId_projectId_fkey" FOREIGN KEY ("toolId", "projectId") REFERENCES "Tool"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

