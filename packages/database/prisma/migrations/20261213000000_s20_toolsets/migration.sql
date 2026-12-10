-- S20: toolsets, their picks, and toolset-scoped API keys.
-- ApiKeyProject.toolsetScoped defaults to false: existing keys stay project-wide.

-- AlterTable
ALTER TABLE "ApiKeyProject" ADD COLUMN     "toolsetScoped" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Toolset" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "createdById" UUID,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "instructions" TEXT,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Toolset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolsetTool" (
    "toolsetId" UUID NOT NULL,
    "toolId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,

    CONSTRAINT "ToolsetTool_pkey" PRIMARY KEY ("toolsetId","toolId")
);

-- CreateTable
CREATE TABLE "ApiKeyToolset" (
    "apiKeyId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "toolsetId" UUID NOT NULL,

    CONSTRAINT "ApiKeyToolset_pkey" PRIMARY KEY ("apiKeyId","toolsetId")
);

-- CreateIndex
CREATE INDEX "Toolset_workspaceId_idx" ON "Toolset"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Toolset_projectId_slug_key" ON "Toolset"("projectId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "Toolset_id_projectId_key" ON "Toolset"("id", "projectId");

-- CreateIndex
CREATE INDEX "ToolsetTool_toolId_idx" ON "ToolsetTool"("toolId");

-- CreateIndex
CREATE INDEX "ToolsetTool_workspaceId_idx" ON "ToolsetTool"("workspaceId");

-- CreateIndex
CREATE INDEX "ApiKeyToolset_toolsetId_idx" ON "ApiKeyToolset"("toolsetId");

-- AddForeignKey
ALTER TABLE "Toolset" ADD CONSTRAINT "Toolset_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Toolset" ADD CONSTRAINT "Toolset_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolsetTool" ADD CONSTRAINT "ToolsetTool_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolsetTool" ADD CONSTRAINT "ToolsetTool_toolsetId_projectId_fkey" FOREIGN KEY ("toolsetId", "projectId") REFERENCES "Toolset"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolsetTool" ADD CONSTRAINT "ToolsetTool_toolId_projectId_fkey" FOREIGN KEY ("toolId", "projectId") REFERENCES "Tool"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKeyToolset" ADD CONSTRAINT "ApiKeyToolset_apiKeyId_projectId_fkey" FOREIGN KEY ("apiKeyId", "projectId") REFERENCES "ApiKeyProject"("apiKeyId", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKeyToolset" ADD CONSTRAINT "ApiKeyToolset_toolsetId_projectId_fkey" FOREIGN KEY ("toolsetId", "projectId") REFERENCES "Toolset"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

