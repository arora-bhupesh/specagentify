-- S08: upstream OAuth2 token state and PKCE sign-in requests.

-- CreateEnum
CREATE TYPE "OAuthStatus" AS ENUM ('DISCONNECTED', 'CONNECTED', 'ERROR');

-- CreateTable
CREATE TABLE "UpstreamOAuthState" (
    "profileId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "status" "OAuthStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "accessTokenSealed" TEXT,
    "refreshTokenSealed" TEXT,
    "tokenType" TEXT,
    "expiresAt" TIMESTAMP(3),
    "scopeGranted" TEXT,
    "lastError" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "retryAfter" TIMESTAMP(3),
    "leaseId" UUID,
    "leaseUntil" TIMESTAMP(3),
    "connectedById" UUID,
    "connectedAt" TIMESTAMP(3),
    "lastRefreshedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UpstreamOAuthState_pkey" PRIMARY KEY ("profileId")
);

-- CreateTable
CREATE TABLE "OAuthAuthorizationRequest" (
    "id" UUID NOT NULL,
    "stateHash" TEXT NOT NULL,
    "workspaceId" UUID NOT NULL,
    "profileId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "codeVerifierSealed" TEXT NOT NULL,
    "configBinding" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OAuthAuthorizationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UpstreamOAuthState_workspaceId_idx" ON "UpstreamOAuthState"("workspaceId");

-- CreateIndex
CREATE INDEX "UpstreamOAuthState_status_expiresAt_idx" ON "UpstreamOAuthState"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "UpstreamOAuthState_profileId_workspaceId_key" ON "UpstreamOAuthState"("profileId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "OAuthAuthorizationRequest_stateHash_key" ON "OAuthAuthorizationRequest"("stateHash");

-- CreateIndex
CREATE INDEX "OAuthAuthorizationRequest_profileId_idx" ON "OAuthAuthorizationRequest"("profileId");

-- CreateIndex
CREATE INDEX "OAuthAuthorizationRequest_workspaceId_idx" ON "OAuthAuthorizationRequest"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "UpstreamAuthProfile_id_workspaceId_key" ON "UpstreamAuthProfile"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "UpstreamOAuthState" ADD CONSTRAINT "UpstreamOAuthState_profileId_workspaceId_fkey" FOREIGN KEY ("profileId", "workspaceId") REFERENCES "UpstreamAuthProfile"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OAuthAuthorizationRequest" ADD CONSTRAINT "OAuthAuthorizationRequest_profileId_workspaceId_fkey" FOREIGN KEY ("profileId", "workspaceId") REFERENCES "UpstreamAuthProfile"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Every OAUTH2 profile has a state row (none can exist before S08; kept for safety).
INSERT INTO "UpstreamOAuthState" ("profileId", "workspaceId", "updatedAt")
SELECT "id", "workspaceId", CURRENT_TIMESTAMP FROM "UpstreamAuthProfile" WHERE "type" = 'OAUTH2'
ON CONFLICT DO NOTHING;
