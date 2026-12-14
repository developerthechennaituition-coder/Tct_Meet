-- CreateTable
CREATE TABLE "ParticipantSession" (
    "id" TEXT NOT NULL,
    "sid" TEXT NOT NULL,
    "roomName" TEXT NOT NULL,
    "meetingId" TEXT,
    "identity" TEXT NOT NULL,
    "lmsUserId" TEXT,
    "name" TEXT,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "joinedAt" TIMESTAMP(3) NOT NULL,
    "leftAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ParticipantSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ParticipantSession_sid_key" ON "ParticipantSession"("sid");

-- CreateIndex
CREATE INDEX "ParticipantSession_meetingId_joinedAt_idx" ON "ParticipantSession"("meetingId", "joinedAt");

-- CreateIndex
CREATE INDEX "ParticipantSession_roomName_leftAt_idx" ON "ParticipantSession"("roomName", "leftAt");

