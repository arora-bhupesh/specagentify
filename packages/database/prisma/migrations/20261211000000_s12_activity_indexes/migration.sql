-- S12: the activity list pages by (createdAt, id); the indexes now cover both.
DROP INDEX "ToolInvocation_projectId_createdAt_idx";
DROP INDEX "ToolInvocation_workspaceId_createdAt_idx";

CREATE INDEX "ToolInvocation_projectId_createdAt_id_idx" ON "ToolInvocation"("projectId", "createdAt", "id");
CREATE INDEX "ToolInvocation_workspaceId_createdAt_id_idx" ON "ToolInvocation"("workspaceId", "createdAt", "id");
