-- Every status change leaves an old copy of the run's row behind, and listing runs by status reads past
-- the old copies until autovacuum removes them. By default it waits until they reach 20% of the table.
ALTER TABLE "workflow_run" SET (autovacuum_vacuum_scale_factor = 0.05);
