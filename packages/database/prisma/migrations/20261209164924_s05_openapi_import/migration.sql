-- CreateEnum
CREATE TYPE "ToolSource" AS ENUM ('OPENAPI', 'MANUAL');

-- CreateEnum
CREATE TYPE "EnrichmentState" AS ENUM ('NONE', 'QUEUED', 'RUNNING', 'READY', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "toolsVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Tool" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "createdById" UUID,
    "source" "ToolSource" NOT NULL,
    "sourceOperationRef" TEXT,
    "lastImportId" UUID,
    "contentHash" TEXT,
    "canonicalName" TEXT NOT NULL,
    "wireName" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "canonicalPath" TEXT NOT NULL,
    "base" JSONB NOT NULL,
    "enrichment" JSONB,
    "overrides" JSONB,
    "enrichmentState" "EnrichmentState" NOT NULL DEFAULT 'NONE',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "removedFromSpecAt" TIMESTAMP(3),
    "enabledBeforeRemoval" BOOLEAN,
    "qualityScore" INTEGER,
    "reviewRequired" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportPreview" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "createdById" UUID,
    "specSha256" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceUrl" TEXT,
    "title" TEXT,
    "specVersion" TEXT,
    "generateOptions" JSONB NOT NULL,
    "diff" JSONB NOT NULL,
    "baseToolsVersion" INTEGER NOT NULL,
    "options" JSONB,
    "committedAt" TIMESTAMP(3),
    "operationId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportPreview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpecImport" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "createdById" UUID,
    "previewId" UUID NOT NULL,
    "title" TEXT,
    "version" TEXT,
    "specSha256" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sourceKind" TEXT NOT NULL,
    "sourceUrl" TEXT,
    "stats" JSONB NOT NULL,
    "operationId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpecImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Tool_workspaceId_idx" ON "Tool"("workspaceId");

-- CreateIndex
CREATE INDEX "Tool_projectId_enabled_idx" ON "Tool"("projectId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "Tool_projectId_sourceOperationRef_key" ON "Tool"("projectId", "sourceOperationRef");

-- CreateIndex
CREATE UNIQUE INDEX "Tool_projectId_canonicalName_key" ON "Tool"("projectId", "canonicalName");

-- CreateIndex
CREATE UNIQUE INDEX "Tool_projectId_wireName_key" ON "Tool"("projectId", "wireName");

-- CreateIndex
CREATE INDEX "ImportPreview_projectId_createdAt_idx" ON "ImportPreview"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "ImportPreview_workspaceId_idx" ON "ImportPreview"("workspaceId");

-- CreateIndex
CREATE INDEX "ImportPreview_expiresAt_idx" ON "ImportPreview"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "SpecImport_previewId_key" ON "SpecImport"("previewId");

-- CreateIndex
CREATE INDEX "SpecImport_projectId_createdAt_idx" ON "SpecImport"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "SpecImport_workspaceId_idx" ON "SpecImport"("workspaceId");

-- AddForeignKey
ALTER TABLE "Tool" ADD CONSTRAINT "Tool_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Tool" ADD CONSTRAINT "Tool_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportPreview" ADD CONSTRAINT "ImportPreview_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportPreview" ADD CONSTRAINT "ImportPreview_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpecImport" ADD CONSTRAINT "SpecImport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpecImport" ADD CONSTRAINT "SpecImport_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (not expressible in schema.prisma) -------------------------

ALTER TABLE "Tool"
  ADD CONSTRAINT "Tool_version_positive" CHECK ("version" > 0);

ALTER TABLE "Tool"
  ADD CONSTRAINT "Tool_openapi_has_ref"
  CHECK ("source" <> 'OPENAPI' OR "sourceOperationRef" IS NOT NULL);

ALTER TABLE "Tool"
  ADD CONSTRAINT "Tool_quality_range"
  CHECK ("qualityScore" IS NULL OR ("qualityScore" BETWEEN 0 AND 100));
