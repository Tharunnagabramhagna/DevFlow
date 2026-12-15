-- Additive migration: distinguish GitHub sign-in identity scopes from repository authorization scopes.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "githubScopes" TEXT;
