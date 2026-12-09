-- CreateEnum
CREATE TYPE "InvocationCaller" AS ENUM ('MCP', 'CONSOLE');

-- CreateTable
CREATE TABLE "ToolInvocation" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "toolId" UUID,
    "toolNameSnapshot" TEXT NOT NULL,
    "caller" "InvocationCaller" NOT NULL,
    "apiKeyId" UUID,
    "userId" UUID,
    "environmentId" UUID,
    "environmentName" TEXT,
    "ok" BOOLEAN NOT NULL,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "httpStatus" INTEGER,
    "durationMs" INTEGER NOT NULL,
    "upstreamMs" INTEGER,
    "input" JSONB,
    "output" JSONB,
    "inputTruncated" BOOLEAN NOT NULL DEFAULT false,
    "outputTruncated" BOOLEAN NOT NULL DEFAULT false,
    "requestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolInvocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ToolInvocation_projectId_createdAt_idx" ON "ToolInvocation"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "ToolInvocation_workspaceId_createdAt_idx" ON "ToolInvocation"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ToolInvocation_toolId_createdAt_idx" ON "ToolInvocation"("toolId", "createdAt");

-- AddForeignKey
ALTER TABLE "ToolInvocation" ADD CONSTRAINT "ToolInvocation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolInvocation" ADD CONSTRAINT "ToolInvocation_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

