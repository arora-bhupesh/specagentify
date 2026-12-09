-- CreateEnum
CREATE TYPE "UpstreamAuthType" AS ENUM ('HEADER', 'API_KEY', 'BEARER', 'BASIC', 'OAUTH2');

-- CreateTable
CREATE TABLE "UpstreamAuthProfile" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "toolId" UUID,
    "environmentId" UUID,
    "createdById" UUID,
    "name" TEXT NOT NULL,
    "type" "UpstreamAuthType" NOT NULL,
    "config" JSONB NOT NULL,
    "secretSealed" TEXT,
    "secretHint" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UpstreamAuthProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UpstreamAuthProfile_workspaceId_idx" ON "UpstreamAuthProfile"("workspaceId");

-- CreateIndex
CREATE INDEX "UpstreamAuthProfile_projectId_toolId_environmentId_idx" ON "UpstreamAuthProfile"("projectId", "toolId", "environmentId");

-- CreateIndex
CREATE UNIQUE INDEX "UpstreamAuthProfile_projectId_name_key" ON "UpstreamAuthProfile"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectEnvironment_id_projectId_key" ON "ProjectEnvironment"("id", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "Tool_id_projectId_key" ON "Tool"("id", "projectId");

-- AddForeignKey
ALTER TABLE "UpstreamAuthProfile" ADD CONSTRAINT "UpstreamAuthProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UpstreamAuthProfile" ADD CONSTRAINT "UpstreamAuthProfile_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UpstreamAuthProfile" ADD CONSTRAINT "UpstreamAuthProfile_toolId_projectId_fkey" FOREIGN KEY ("toolId", "projectId") REFERENCES "Tool"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UpstreamAuthProfile" ADD CONSTRAINT "UpstreamAuthProfile_environmentId_projectId_fkey" FOREIGN KEY ("environmentId", "projectId") REFERENCES "ProjectEnvironment"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written (not expressible in schema.prisma) -------------------------

-- At most one ACTIVE profile per scope (project, tool or all, environment or
-- all). NULLS NOT DISTINCT (Postgres 15+) makes "all tools" one scope.
CREATE UNIQUE INDEX "UpstreamAuthProfile_one_active_per_scope"
  ON "UpstreamAuthProfile"("projectId", "toolId", "environmentId")
  NULLS NOT DISTINCT
  WHERE "isActive";

ALTER TABLE "UpstreamAuthProfile"
  ADD CONSTRAINT "UpstreamAuthProfile_version_positive" CHECK ("version" > 0);

-- Never store a hint without a secret.
ALTER TABLE "UpstreamAuthProfile"
  ADD CONSTRAINT "UpstreamAuthProfile_hint_needs_secret"
  CHECK ("secretHint" IS NULL OR "secretSealed" IS NOT NULL);
