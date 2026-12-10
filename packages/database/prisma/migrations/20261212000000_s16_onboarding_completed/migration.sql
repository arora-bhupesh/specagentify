-- S16: remember that a workspace finished the first-run checklist.
ALTER TABLE "Workspace" ADD COLUMN "onboardingCompletedAt" TIMESTAMP(3);
