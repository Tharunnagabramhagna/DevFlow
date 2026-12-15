# DevFlow local migration 14 approval plan

**Pending approval.** This is for a local PostgreSQL 17 database already at migration 13. No everyday database changes have been made as part of the review.

The new migration creates `ai_usage_counters` with a scope primary key, usage count and update time. Both starter limits default to zero. If either is zero, shared Gemini is off and status pages skip the table. Migration 13 supports this mode, session-only personal keys and independent on-device summaries. Apply migration 14 before enabling both positive limits. Missing counters block shared access. The one-time allowance has no automatic reset.

## 1. Preflight

Use a fresh Windows PowerShell 7 session with the intended **local** DevFlow database URL already loaded privately as `DATABASE_URL`. Use the backend's effective setting, which takes precedence over the repository root. Do not paste credentials into commands or the review report. The user needs local database backup and create-database rights. Stop DevFlow writes before starting. Leave other apps and databases alone. Keep this PowerShell window open for all steps.

Check the printed target against the intended local instance. Stop on any mismatch, failed check or unexpected migration. Read the SQL and confirm it only creates the counter table. If migration 14 is already installed, skip the upgrade.

```powershell
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath 'C:\DevFlow(From code to cash)'
$pg = 'C:\Program Files\PostgreSQL\17\bin'
$schema = 'database/prisma/schema.prisma'
if (!$env:DATABASE_URL) { throw 'Load the intended local DATABASE_URL privately first.' }
$url = [uri]$env:DATABASE_URL
if ($url.Scheme -notin 'postgres','postgresql' -or $url.Host -notin '127.0.0.1','localhost' -or
    $url.Query -notin '','?schema=public' -or $url.Fragment -or
    $url.AbsolutePath -notmatch '^/[A-Za-z0-9_]+$' -or !$url.UserInfo -or $env:PGSERVICE -or $env:PGHOSTADDR) {
  throw 'Stop and review the target. Requires a direct loopback URL and public schema.'
}
$db = $url.AbsolutePath.TrimStart('/')
$env:PGHOST = $url.Host
$env:PGPORT = if ($url.Port -gt 0) { [string]$url.Port } else { '5432' }
$loginParts = $url.UserInfo.Split(':',2)
$env:PGUSER = [uri]::UnescapeDataString($loginParts[0])
if ($loginParts.Count -eq 2) { $env:PGPASSWORD = [uri]::UnescapeDataString($loginParts[1]) }
function Invoke-ReviewQuery([string]$Name, [string]$Sql) {
  & "$pg\psql.exe" -X -A -t -v ON_ERROR_STOP=1 -d $Name -c $Sql
  if ($LASTEXITCODE) { throw 'PostgreSQL check failed' }
}
function Get-ReviewSnapshot([string]$Name) {
  foreach ($table in @('users','projects','project_members','milestones','milestone_revisions','milestone_approvals','evidence','payments')) {
    Invoke-ReviewQuery $Name "SELECT '$table',count(*),md5(coalesce(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),'')) FROM public.$table t"
  }
}
$history = 'SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"'
$pending = '20261215140000_ai_usage_counters'
$dirs = @(Get-ChildItem database/prisma/migrations -Directory | Sort-Object Name)
$applied = @(Invoke-ReviewQuery $db $history)
Invoke-ReviewQuery $db 'SELECT current_database(),inet_server_addr(),inet_server_port(),current_schema()'
if ($dirs.Count -ne 14 -or $dirs[-1].Name -ne $pending -or $applied.Count -ne 13 -or
    (Compare-Object $applied $dirs[0..12].Name) -or
    (Invoke-ReviewQuery $db "SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL") -ne '0' -or
    (Invoke-ReviewQuery $db "SELECT to_regclass('public.ai_usage_counters') IS NULL") -ne 't') {
  throw 'Stop. Expected exactly the first 13 migrations with only migration 14 pending.'
}
Get-Content -LiteralPath "$($dirs[-1].FullName)\migration.sql"
```

## 2. Back up and verify a separate restore

Proceed only after approving the local target. This creates a private custom-format dump outside the checkout and a new database. Keep both private. The dump contains local account data. The comparison checks the migration history and row counts and contents of the listed core tables without printing user data. It does not cover local files in upload storage. Preserve those files separately for a complete application backup.

```powershell
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$restore = "devflow_restore_$stamp"
$backup = Join-Path $env:LOCALAPPDATA "DevFlow-backups\$db-$stamp.dump"
New-Item -ItemType Directory -Path (Split-Path $backup) -Force | Out-Null
if (Test-Path $backup) { throw 'Backup file exists' }
$before = @(Get-ReviewSnapshot $db)
& "$pg\pg_dump.exe" --format=custom --file=$backup --dbname=$db
if ($LASTEXITCODE) { throw 'Backup failed' }
Get-FileHash -LiteralPath $backup -Algorithm SHA256
& "$pg\createdb.exe" -T template0 $restore
if ($LASTEXITCODE) { throw 'Could not create a new verification database' }
& "$pg\pg_restore.exe" --no-owner --no-acl --exit-on-error --single-transaction -d $restore $backup
if ($LASTEXITCODE) { throw 'Verification restore failed' }
if ((Compare-Object $applied @(Invoke-ReviewQuery $restore $history)) -or
    (Compare-Object $before @(Get-ReviewSnapshot $restore))) { throw 'Restore differs' }
$verifiedTarget = $env:DATABASE_URL
"Verified the backup in $restore"
```

## 3. Apply only after explicit migration approval

Keep writes stopped. Use the same unchanged checkout and session as above. Confirm the only pending folder is `20261215140000_ai_usage_counters`. Run the following block only after the restore comparison succeeds.

```powershell
if (!$verifiedTarget -or $env:DATABASE_URL -cne $verifiedTarget -or
    (Compare-Object $before @(Get-ReviewSnapshot $db)) -or
    (Compare-Object $applied @(Invoke-ReviewQuery $db $history))) { throw 'Preflight changed' }
node node_modules/prisma/build/index.js migrate deploy --schema $schema
if ($LASTEXITCODE) { throw 'Migration failed. Keep the app stopped.' }
node node_modules/prisma/build/index.js migrate status --schema $schema
if ($LASTEXITCODE -or (Compare-Object $dirs.Name @(Invoke-ReviewQuery $db $history)) -or
    (Compare-Object $before @(Get-ReviewSnapshot $db)) -or
    (Invoke-ReviewQuery $db 'SELECT count(*) FROM public.ai_usage_counters') -ne '0') {
  throw 'Post-migration verification failed. Keep the app stopped.'
}
'14 migrations, prior data unchanged, counters empty.'
```

If the checkout's generated Prisma client is stale, run `npm.cmd run prisma:generate --prefix backend`. The reviewed checkout already has the counter model. Restart DevFlow with starter limits still off, check login, projects, an existing milestone and Integrations before enabling any new configuration. No external test or payment action is needed. Close the PowerShell session when finished.

## Recovery

On any failure leave writes stopped. Preserve the migrated database and dump. Do not reset, drop or overwrite the original database. Recheck the separate restored database by running the history and snapshot comparisons from step 2. If rollback is approved, use the previous app revision and point **only local DevFlow** at the verified restore through its private database setting. Confirm account access, projects, milestones, evidence and exact approval links before resuming writes. A restore only recovers data through the backup time.
