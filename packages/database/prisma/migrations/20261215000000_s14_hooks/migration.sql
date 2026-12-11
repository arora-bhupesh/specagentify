-- S14: hooks (declarative request/response transforms).
-- Shape rules are CHECK constraints; steps are validated by packages/shared.

-- CreateEnum
CREATE TYPE "HookPhase" AS ENUM ('PRE', 'POST', 'ERROR');

-- AlterTable
ALTER TABLE "ToolInvocation" ADD COLUMN     "appliedHooks" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Hook" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "createdById" UUID,
    "scope" "PolicyScope" NOT NULL,
    "projectId" UUID,
    "toolId" UUID,
    "phase" "HookPhase" NOT NULL,
    "name" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "appliesTo" JSONB,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Hook_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Hook_workspaceId_scope_idx" ON "Hook"("workspaceId", "scope");

-- CreateIndex
CREATE INDEX "Hook_projectId_idx" ON "Hook"("projectId");

-- CreateIndex
CREATE INDEX "Hook_toolId_idx" ON "Hook"("toolId");

-- AddForeignKey
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_toolId_projectId_fkey" FOREIGN KEY ("toolId", "projectId") REFERENCES "Tool"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Shape rules (S14).
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_scope_targets_check" CHECK (
  ("scope" = 'ACCOUNT' AND "projectId" IS NULL AND "toolId" IS NULL) OR
  ("scope" = 'PROJECT' AND "projectId" IS NOT NULL AND "toolId" IS NULL) OR
  ("scope" = 'TOOL' AND "projectId" IS NOT NULL AND "toolId" IS NOT NULL)
);
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_applies_to_scope_check" CHECK (
  "appliesTo" IS NULL OR "scope" <> 'TOOL'
);
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_steps_array_check" CHECK (
  jsonb_typeof("steps") = 'array'
);
ALTER TABLE "Hook" ADD CONSTRAINT "Hook_priority_check" CHECK (
  "priority" BETWEEN 0 AND 1000
);
