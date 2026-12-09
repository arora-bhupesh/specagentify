-- CreateEnum
CREATE TYPE "OperationType" AS ENUM ('OPENAPI_IMPORT', 'SCHEMA_ENRICHMENT', 'OAUTH_REFRESH', 'RETENTION_SWEEP', 'SECRET_ROTATION', 'EVAL_RUN');

-- CreateEnum
CREATE TYPE "OperationStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "Operation" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID,
    "createdById" UUID,
    "type" "OperationType" NOT NULL,
    "jobType" TEXT NOT NULL,
    "status" "OperationStatus" NOT NULL DEFAULT 'QUEUED',
    "summary" TEXT,
    "input" JSONB,
    "output" JSONB,
    "progress" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "toolCount" INTEGER,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "costMicroUsd" INTEGER,
    "durationMs" INTEGER,
    "parentId" UUID,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "deadLetteredAt" TIMESTAMP(3),

    CONSTRAINT "Operation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxMessage" (
    "id" UUID NOT NULL,
    "routingKey" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "headers" JSONB NOT NULL DEFAULT '{}',
    "operationId" UUID,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboxMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedMessage" (
    "key" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedMessage_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "Operation_workspaceId_queuedAt_idx" ON "Operation"("workspaceId", "queuedAt");

-- CreateIndex
CREATE INDEX "Operation_workspaceId_projectId_type_idx" ON "Operation"("workspaceId", "projectId", "type");

-- CreateIndex
CREATE INDEX "Operation_parentId_idx" ON "Operation"("parentId");

-- CreateIndex
CREATE INDEX "Operation_status_heartbeatAt_idx" ON "Operation"("status", "heartbeatAt");

-- CreateIndex
CREATE INDEX "OutboxMessage_operationId_idx" ON "OutboxMessage"("operationId");

-- CreateIndex
CREATE INDEX "OutboxMessage_sentAt_idx" ON "OutboxMessage"("sentAt");

-- CreateIndex
CREATE INDEX "ProcessedMessage_processedAt_idx" ON "ProcessedMessage"("processedAt");

-- AddForeignKey
ALTER TABLE "Operation" ADD CONSTRAINT "Operation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Operation" ADD CONSTRAINT "Operation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written (not expressible in schema.prisma) -------------------------

-- The relay's claim query only ever looks at unsent rows.
CREATE INDEX "OutboxMessage_unsent_availableAt"
  ON "OutboxMessage"("availableAt") WHERE "sentAt" IS NULL;

ALTER TABLE "Operation"
  ADD CONSTRAINT "Operation_attempt_positive" CHECK ("attempt" > 0);
