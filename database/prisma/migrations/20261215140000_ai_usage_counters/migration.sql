-- CreateTable
CREATE TABLE "ai_usage_counters" (
    "scope" TEXT NOT NULL,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_usage_counters_pkey" PRIMARY KEY ("scope")
);
