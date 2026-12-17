-- S17: evaluation suites, runs and results; live evaluation calls in the activity log.
-- AlterEnum
ALTER TYPE "InvocationCaller" ADD VALUE 'EVAL';

-- CreateTable
CREATE TABLE "EvalSuite" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "createdById" UUID,
    "name" VARCHAR(80) NOT NULL,
    "tasks" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvalSuite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvalRun" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "suiteId" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "createdById" UUID,
    "model" VARCHAR(100) NOT NULL,
    "live" BOOLEAN NOT NULL DEFAULT false,
    "toolsetId" UUID,
    "toolsetName" VARCHAR(80),
    "tasks" JSONB NOT NULL,
    "taskCount" INTEGER NOT NULL,
    "toolCount" INTEGER,
    "fingerprint" VARCHAR(64),
    "metrics" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "EvalRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvalTaskResult" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "failures" TEXT[],
    "calls" JSONB NOT NULL,
    "answer" TEXT,

    CONSTRAINT "EvalTaskResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EvalSuite_workspaceId_idx" ON "EvalSuite"("workspaceId");

-- CreateIndex
CREATE INDEX "EvalSuite_projectId_idx" ON "EvalSuite"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "EvalSuite_id_projectId_key" ON "EvalSuite"("id", "projectId");

-- CreateIndex
CREATE INDEX "EvalRun_workspaceId_idx" ON "EvalRun"("workspaceId");

-- CreateIndex
CREATE INDEX "EvalRun_suiteId_createdAt_idx" ON "EvalRun"("suiteId", "createdAt");

-- CreateIndex
CREATE INDEX "EvalRun_createdAt_idx" ON "EvalRun"("createdAt");

-- CreateIndex
CREATE INDEX "EvalTaskResult_workspaceId_idx" ON "EvalTaskResult"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "EvalTaskResult_runId_taskId_key" ON "EvalTaskResult"("runId", "taskId");

-- AddForeignKey
ALTER TABLE "EvalSuite" ADD CONSTRAINT "EvalSuite_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalSuite" ADD CONSTRAINT "EvalSuite_projectId_workspaceId_fkey" FOREIGN KEY ("projectId", "workspaceId") REFERENCES "Project"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalRun" ADD CONSTRAINT "EvalRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalRun" ADD CONSTRAINT "EvalRun_suiteId_projectId_fkey" FOREIGN KEY ("suiteId", "projectId") REFERENCES "EvalSuite"("id", "projectId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalTaskResult" ADD CONSTRAINT "EvalTaskResult_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvalTaskResult" ADD CONSTRAINT "EvalTaskResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "EvalRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

