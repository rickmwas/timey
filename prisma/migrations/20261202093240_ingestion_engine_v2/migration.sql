-- CreateEnum
CREATE TYPE "ImportMode" AS ENUM ('REPLACE_PERIOD', 'APPEND_TO_PERIOD');

-- AlterEnum
ALTER TYPE "StagedValidationStatus" ADD VALUE 'WARNING';

-- AlterTable
ALTER TABLE "ClassReminderLog" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "CourseAlias" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "ImportJob" ADD COLUMN     "importMode" "ImportMode" NOT NULL DEFAULT 'REPLACE_PERIOD',
ADD COLUMN     "policySnapshot" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "warningRows" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "LecturerAlias" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "OutboxEvent" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Programme" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "ProgrammeCourse" ALTER COLUMN "id" DROP DEFAULT;

-- AlterTable
ALTER TABLE "School" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "StagedTimetableEntry" ADD COLUMN     "findings" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "sheetName" TEXT;

-- AlterTable
ALTER TABLE "StudentEnrollment" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "TeachingAssignment" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updatedAt" DROP DEFAULT;

-- CreateTable
CREATE TABLE "PushSubscription" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

-- AddForeignKey
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
