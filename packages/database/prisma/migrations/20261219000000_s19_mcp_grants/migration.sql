-- S19: OAuth grants for MCP clients.

-- AlterTable
ALTER TABLE "ToolInvocation" ADD COLUMN     "mcpGrantId" UUID;

-- CreateTable
CREATE TABLE "McpGrant" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "clientId" VARCHAR(255) NOT NULL,
    "clientName" VARCHAR(200) NOT NULL,
    "projectId" UUID NOT NULL,
    "toolsetId" UUID,
    "capabilities" TEXT[],
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpGrant_workspaceId_createdAt_idx" ON "McpGrant"("workspaceId", "createdAt");

-- One active grant per person and client (hand-written, partial); it also
-- serves the per-request lookup on /mcp.
CREATE UNIQUE INDEX "McpGrant_active_user_client_key" ON "McpGrant"("userId", "clientId")
    WHERE "revokedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "McpGrant" ADD CONSTRAINT "McpGrant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpGrant" ADD CONSTRAINT "McpGrant_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpGrant" ADD CONSTRAINT "McpGrant_toolsetId_projectId_fkey" FOREIGN KEY ("toolsetId", "projectId") REFERENCES "Toolset"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;
