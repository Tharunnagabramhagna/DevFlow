-- Run with psql -X against an empty, disposable loopback database.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'devflow_legacy' OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
     OR to_regclass('public.users') IS NOT NULL THEN
    RAISE EXCEPTION 'Expected a fresh local devflow_legacy database';
  END IF;
END $$;

\ir ../../database/prisma/migrations/0_init/migration.sql
\ir ../../database/prisma/migrations/20261107_active_invoice_constraint/migration.sql
\ir ../../database/prisma/migrations/20261107_counterparty_separation_check/migration.sql
\ir ../../database/prisma/migrations/20261107_financial_amount_positive_checks/migration.sql
\ir ../../database/prisma/migrations/20261107_refund_capture_ownership_check/migration.sql
\ir ../../database/prisma/migrations/20261107_unique_pending_invitation/migration.sql
\ir ../../database/prisma/migrations/20261108_optional_encrypted_github_token/migration.sql
\ir ../../database/prisma/migrations/20261108_project_ai_analyses/migration.sql
\ir ../../database/prisma/migrations/20261112163800_resume_studio_and_talent_marketplace/migration.sql
\ir ../../database/prisma/migrations/20261112213300_add_github_app_installations/migration.sql
\ir ../../database/prisma/migrations/20261112_github_onboarding_and_repo_sync/migration.sql

INSERT INTO users (id, name, email, role, "updatedAt") VALUES
  ('client', 'Example Client', 'client@example.test', 'CLIENT', now()),
  ('dev', 'Example Developer', 'dev@example.test', 'FREELANCER', now());
INSERT INTO projects (id, title, "createdById", "clientId", "updatedAt")
  VALUES ('project', 'Synthetic project', 'client', 'client', now());
INSERT INTO milestones (id, "projectId", title, status, "paymentAmount", "updatedAt")
  VALUES ('legacy', 'project', 'Legacy milestone', 'APPROVED', 123.45, now());
INSERT INTO evidence (id, "milestoneId", "uploadedById", type, title, "textNote")
  VALUES ('note', 'legacy', 'dev', 'TEXT_NOTE', 'Legacy evidence', 'Synthetic note');
INSERT INTO milestone_approvals (id, "milestoneId", "approvedById", decision, feedback)
  VALUES ('decision', 'legacy', 'client', 'APPROVED', 'Accepted before snapshots');

-- Exercise transactional recovery before applying the same migration for real.
BEGIN;
\ir ../../database/prisma/migrations/20261214090000_delivery_revisions/migration.sql
ROLLBACK;
DO $$ BEGIN
  IF to_regclass('public.milestone_revisions') IS NOT NULL OR
     NOT EXISTS (SELECT FROM milestone_approvals WHERE id = 'decision') THEN
    RAISE EXCEPTION 'Rollback did not preserve pre-migration data';
  END IF;
END $$;

\ir ../../database/prisma/migrations/20261214090000_delivery_revisions/migration.sql

DO $$ BEGIN
  IF EXISTS (SELECT FROM milestone_revisions) OR NOT EXISTS (
    SELECT FROM milestone_approvals a
      JOIN milestones m ON m.id = a."milestoneId"
      JOIN evidence e ON e."milestoneId" = m.id
    WHERE m."paymentAmount" = 123.45 AND m.status = 'APPROVED'
      AND a."revisionId" IS NULL AND a."approvedById" = 'client' AND a.decision = 'APPROVED'
      AND a.feedback = 'Accepted before snapshots' AND e."textNote" = 'Synthetic note'
  ) THEN RAISE EXCEPTION 'Unexpected legacy data after migration'; END IF;
END $$;
\echo Legacy migration and transactional rollback passed
