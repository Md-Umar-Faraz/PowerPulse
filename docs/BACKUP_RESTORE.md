# PowerPulse PostgreSQL Backup & Restore

Always store backups **outside** the `powerpulse_pgdata` Docker volume (such as `./backups/`, which is gitignored, and off-host object storage). Use `docker compose exec -T db ...` over the container's local Unix socket so PostgreSQL passwords never appear in process arguments or shell history. (For TCP connections, use a `0600` `.pgpass` file referenced via `PGPASSFILE`.)

---

## 1. Create a Timestamped Custom-Format Backup (`pg_dump -Fc`)

### Linux / macOS (Bash)
```bash
mkdir -p backups
TS=$(date +%Y%m%d_%H%M%S)
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "backups/powerpulse_${TS}.dump"
```

### Windows (PowerShell)
Avoid `>` stdout redirection in Windows PowerShell 5.1, which can alter line endings/encoding on binary archives; dump inside `/tmp` and copy with `docker cp`:

```powershell
New-Item -ItemType Directory -Force -Path backups | Out-Null
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$dumpPath = "backups/powerpulse_$ts.dump"
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges -f /tmp/powerpulse_backup.dump'
docker cp powerpulse-db:/tmp/powerpulse_backup.dump $dumpPath
docker compose exec -T db rm -f /tmp/powerpulse_backup.dump
```

### Inspect Archive Table of Contents
```bash
docker cp backups/powerpulse_<TS>.dump powerpulse-db:/tmp/verify.dump
docker compose exec -T db pg_restore --list /tmp/verify.dump
docker compose exec -T db rm -f /tmp/verify.dump
```

---

## 2. Safe Restore Verification (Isolated Temporary Database)

Never restore directly over the live database before validating the dump inside an isolated temporary database (`powerpulse_restore_verify`):

```bash
# 1. Create isolated verification database
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS powerpulse_restore_verify;" -c "CREATE DATABASE powerpulse_restore_verify;"'

# 2. Restore custom-format archive into the temporary database
docker cp backups/powerpulse_<TS>.dump powerpulse-db:/tmp/restore.dump
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d powerpulse_restore_verify --no-owner --no-privileges --exit-on-error /tmp/restore.dump'
docker compose exec -T db rm -f /tmp/restore.dump

# 3. Verify row counts and constraints
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d powerpulse_restore_verify -c "SELECT count(*) AS hourly FROM hourly_consumption;" -c "SELECT constraint_type, count(*) FROM information_schema.table_constraints WHERE table_schema='\''public'\'' GROUP BY constraint_type;"'

# 4. Drop temporary database after checks pass
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE powerpulse_restore_verify;"'
```

---

## 3. Retention Guidelines

- Retain **7 daily**, **4 weekly**, and **3 monthly** encrypted off-host copies.
- Run temporary-database restore verification periodically and before every major schema or PostgreSQL upgrade.

---

## 4. Neon PostgreSQL Operational Backup & Restore Guidance

- **Pooled vs. Direct Connections:**
  - **Runtime (`DATABASE_URL` on Render):** Uses Neon's `-pooler` (PgBouncer) endpoint for application queries with `DB_DISABLE_PREPARED_STATEMENTS=true`.
  - **Administration (`pg_dump`, `pg_restore`, `alembic`, `create_admin`):** Always use Neon's **direct** (non-pooled) TLS connection endpoint. `pg_dump`, `pg_restore`, and DDL migrations require direct session connectivity rather than transaction pooling.
- **Credential Hygiene (Never Expose in Shell History or Logs):**
  - Never pass database URLs or passwords directly as literal command-line arguments or store them inside tracked files.
  - On Linux/macOS, reference a `0600` `.pgpass` file via `PGPASSFILE` or prompt interactively into a process-scoped variable without echo (`read -rs`) and `unset` it immediately afterward.
  - On Windows PowerShell, prompt via `Read-Host -AsSecureString` into a process-scoped variable (or `PGPASSFILE`) and clear it in a `finally` block (`Remove-Item Env:...`).
- **Neon Branches & Logical Dumps:**
  - Before risky schema migrations or manual administrative updates, create an isolated Neon branch (or logical `pg_dump -Fc --no-owner --no-privileges` archive stored outside Git in `./backups/` or encrypted off-host storage) using the **direct** connection URL.
  - Verify restores against an isolated branch or temporary local PostgreSQL database before touching `production`.
