-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'LMS';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "lmsUserId" TEXT;

-- AlterTable
ALTER TABLE "Meeting" ADD COLUMN     "lmsScheduleDetailsId" TEXT;

-- CreateTable
CREATE TABLE "LmsEntryCode" (
    "code" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "lmsRole" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LmsEntryCode_pkey" PRIMARY KEY ("code")
);

-- CreateIndex
CREATE INDEX "LmsEntryCode_expiresAt_idx" ON "LmsEntryCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_lmsUserId_key" ON "User"("lmsUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Meeting_lmsScheduleDetailsId_key" ON "Meeting"("lmsScheduleDetailsId");

