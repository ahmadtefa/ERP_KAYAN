-- A depreciation run can be reversed (latest month of its assets only): the run keeps its row,
-- its asset lines are removed so the month can be run again, and the reversal entry is recorded.
ALTER TABLE "depreciation_runs" ADD COLUMN "reversedAt" TIMESTAMP(3);
ALTER TABLE "depreciation_runs" ADD COLUMN "reversalEntryId" UUID;
