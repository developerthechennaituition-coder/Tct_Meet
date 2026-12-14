-- AlterTable
ALTER TABLE "Meeting" ADD COLUMN "lmsCourseId" TEXT;

-- AlterTable
ALTER TABLE "MeetingFile" ADD COLUMN "uploadedByName" TEXT;

-- CreateIndex
CREATE INDEX "Meeting_lmsCourseId_idx" ON "Meeting"("lmsCourseId");
