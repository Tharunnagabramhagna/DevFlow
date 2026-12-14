-- Existing approvals stay unbound. No historical evidence can be reconstructed reliably.
CREATE TABLE "milestone_revisions" (
  "id" TEXT PRIMARY KEY,
  "milestoneId" TEXT NOT NULL REFERENCES "milestones"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "number" INTEGER NOT NULL CHECK ("number" > 0),
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "submittedById" TEXT NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "developerName" TEXT NOT NULL,
  "clientId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "clientName" TEXT NOT NULL,
  "projectTitle" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "requirements" TEXT[] NOT NULL,
  "paymentAmount" DECIMAL(12,2) NOT NULL CHECK ("paymentAmount" > 0),
  "currency" VARCHAR(3) NOT NULL,
  "evidence" JSONB NOT NULL CHECK (jsonb_array_length("evidence") > 0),
  UNIQUE ("milestoneId", "number"),
  UNIQUE ("milestoneId", "id")
);

ALTER TABLE "milestone_approvals" ADD COLUMN "revisionId" TEXT,
  ADD UNIQUE ("milestoneId", "revisionId"),
  ADD FOREIGN KEY ("milestoneId", "revisionId")
    REFERENCES "milestone_revisions"("milestoneId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION protect_delivery_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Delivery history is immutable';
END;
$$;

CREATE TRIGGER immutable_revision BEFORE UPDATE OR DELETE ON "milestone_revisions"
  FOR EACH ROW EXECUTE FUNCTION protect_delivery_history();
CREATE TRIGGER immutable_decision BEFORE UPDATE OR DELETE ON "milestone_approvals"
  FOR EACH ROW WHEN (OLD."revisionId" IS NOT NULL) EXECUTE FUNCTION protect_delivery_history();
