#!/usr/bin/env bash
# ==============================================================================
# Skrip Restore Database & Berkas (Fase 7 - Checkpoint 7A)
# Sesuai prd.md §18 dan 07-fase7-hardening-ops.md.
#
# Penggunaan:
#   ./scripts/restore.sh <file_backup.tar.gz> [target_database]
#   Target default: asisten_restore_test
# ==============================================================================

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PROJECT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)

# 1. Validasi argumen
if [ $# -lt 1 ]; then
  echo "Penggunaan: $0 <file_backup.tar.gz> [target_database]"
  echo "Contoh: $0 data/backups/daily/asisten_backup_XXXX.tar.gz asisten_restore_test"
  exit 1
fi

BACKUP_FILE="$1"
TARGET_DB="${2:-asisten_restore_test}"

if [ ! -f "$BACKUP_FILE" ]; then
  echo "[ERROR] File backup tidak ditemukan: $BACKUP_FILE" >&2
  exit 1
fi

# 2. Muat environment dari .env
if [ -f "$PROJECT_DIR/.env" ]; then
  set -a
  source <(grep -v '^#' "$PROJECT_DIR/.env" | grep -v '^\s*$' || true)
  set +a
fi

DB_URL="${DATABASE_URL:-postgres://asisten:asisten@127.0.0.1:5432/asisten}"

PARSED_DB=$(node -e '
try {
  const u = new URL(process.env.DB_URL);
  console.log(`${u.username}|${u.password}|${u.hostname}|${u.port || "5432"}|${u.pathname.replace(/^\//, "")}`);
} catch (e) {
  console.log("asisten||127.0.0.1|5432|asisten");
}
')

IFS='|' read -r DB_USER DB_PASS DB_HOST DB_PORT DB_NAME <<< "$PARSED_DB"

DB_USER="${DB_USER:-asisten}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"

echo "[INFO] [$(date +"%Y-%m-%d %H:%M:%S")] Memulai restore dari $BACKUP_FILE ke target database: $TARGET_DB..."

# 3. Ekstrak arsip ke folder sementara
TMP_RESTORE=$(mktemp -d -t asisten_restore_XXXXXX)
trap 'rm -rf "$TMP_RESTORE"' EXIT

tar -xzf "$BACKUP_FILE" -C "$TMP_RESTORE"

if [ ! -f "$TMP_RESTORE/database.dump" ]; then
  echo "[ERROR] database.dump tidak ditemukan di dalam arsip backup!" >&2
  exit 1
fi

# 4. Buat ulang database target (drop & create)
echo "[INFO] Menyiapkan database target: $TARGET_DB..."
if command -v psql >/dev/null 2>&1; then
  PGPASSWORD="${DB_PASS:-}" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d postgres -c "DROP DATABASE IF EXISTS $TARGET_DB;" -c "CREATE DATABASE $TARGET_DB;"
elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -q "asisten-postgres"; then
  docker exec -e PGPASSWORD="${DB_PASS:-}" asisten-postgres psql -U "$DB_USER" -d postgres -c "DROP DATABASE IF EXISTS $TARGET_DB;" -c "CREATE DATABASE $TARGET_DB;"
else
  echo "[ERROR] Tidak dapat mengakses PostgreSQL!" >&2
  exit 1
fi

# 5. Restore database dump
echo "[INFO] Melakukan pg_restore ke $TARGET_DB..."
if command -v pg_restore >/dev/null 2>&1; then
  PGPASSWORD="${DB_PASS:-}" pg_restore -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$TARGET_DB" --no-owner "$TMP_RESTORE/database.dump" || true
elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -q "asisten-postgres"; then
  docker exec -i -e PGPASSWORD="${DB_PASS:-}" asisten-postgres pg_restore -U "$DB_USER" -d "$TARGET_DB" --no-owner < "$TMP_RESTORE/database.dump" || true
fi

echo "[SUCCESS] Restore database ke $TARGET_DB selesai."

# 6. Tampilkan metadata jika ada
if [ -f "$TMP_RESTORE/metadata.json" ]; then
  echo "[INFO] Metadata Backup:"
  cat "$TMP_RESTORE/metadata.json"
  echo ""
fi
