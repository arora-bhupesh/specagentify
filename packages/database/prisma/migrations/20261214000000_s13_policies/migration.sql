-- S13: policies (guidance and guardrails) bound by id to workspace, project or tool.
-- Shape rules are CHECK constraints; Project.policyVersion keys the MCP registry cache.

-- CreateEnum
CREATE TYPE "PolicyScope" AS ENUM ('ACCOUNT', 'PROJECT', 'TOOL');

-- CreateEnum
CREATE TYPE "PolicyKind" AS ENUM ('GUIDANCE', 'GUARDRAIL');

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "policyVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Policy" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "createdById" UUID,
    "scope" "PolicyScope" NOT NULL,
    "projectId" UUID,
    "toolId" UUID,
    "kind" "PolicyKind" NOT NULL,
    "name" TEXT NOT NULL,
    "content" TEXT,
    "appliesTo" JSONB,
    "guardrail" JSONB,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Policy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Policy_workspaceId_scope_idx" ON "Policy"("workspaceId", "scope");

-- CreateIndex
CREATE INDEX "Policy_projectId_idx" ON "Policy"("projectId");

-- CreateIndex
CREATE INDEX "Policy_toolId_idx" ON "Policy"("toolId");

-- AddForeignKey
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_toolId_projectId_fkey" FOREIGN KEY ("toolId", "projectId") REFERENCES "Tool"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Scope ⇒ targets. (Composite FKs are MATCH SIMPLE, so these are what make
-- a TOOL policy really carry both ids.)
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_scope_targets_check" CHECK (
  ("scope" = 'ACCOUNT' AND "projectId" IS NULL AND "toolId" IS NULL) OR
  ("scope" = 'PROJECT' AND "projectId" IS NOT NULL AND "toolId" IS NULL) OR
  ("scope" = 'TOOL' AND "projectId" IS NOT NULL AND "toolId" IS NOT NULL)
);

-- Kind ⇒ fields; appliesTo only on workspace/project guidance.
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_kind_fields_check" CHECK (
  ("kind" = 'GUIDANCE' AND "content" IS NOT NULL AND "guardrail" IS NULL) OR
  ("kind" = 'GUARDRAIL' AND "guardrail" IS NOT NULL AND "appliesTo" IS NULL)
);
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_applies_to_scope_check" CHECK (
  "appliesTo" IS NULL OR "scope" <> 'TOOL'
);

ALTER TABLE "Policy" ADD CONSTRAINT "Policy_priority_check" CHECK (
  "priority" BETWEEN 0 AND 1000
);
