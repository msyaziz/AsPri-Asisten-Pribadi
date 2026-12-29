#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PROJECT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)

if [ -f "$PROJECT_DIR/.env" ]; then
  set -a
  source <(grep -v '^#' "$PROJECT_DIR/.env" | grep -v '^\s*$' || true)
  set +a
fi

BACKUP_DIR="${BACKUP_DIR:-$PROJECT_DIR/data/backups}"
DAILY_DIR="$BACKUP_DIR/daily"
WEEKLY_DIR="$BACKUP_DIR/weekly"

mkdir -p "$DAILY_DIR" "$WEEKLY_DIR"

TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
DOW=$(date +"%u") # 1=Senin, ..., 7=Minggu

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
DB_NAME="${DB_NAME:-asisten}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"

echo "[INFO] [$(date +"%Y-%m-%d %H:%M:%S")] Memulai proses backup untuk database: $DB_NAME ($DB_HOST:$DB_PORT)..."

TMP_STAGING=$(mktemp -d -t asisten_backup_XXXXXX)
trap 'rm -rf "$TMP_STAGING"' EXIT

DUMP_FILE="$TMP_STAGING/database.dump"

if command -v pg_dump >/dev/null 2>&1; then
  echo "[INFO] Menjalankan pg_dump lokal..."
  PGPASSWORD="${DB_PASS:-}" pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -Fc > "$DUMP_FILE"
elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -q "asisten-postgres"; then
  echo "[INFO] Menjalankan pg_dump melalui Docker container asisten-postgres..."
  docker exec -e PGPASSWORD="${DB_PASS:-}" asisten-postgres pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc > "$DUMP_FILE"
else
  echo "[ERROR] pg_dump tidak ditemukan di host dan docker container asisten-postgres tidak berjalan!" >&2
  exit 1
fi

if [ ! -s "$DUMP_FILE" ]; then
  echo "[ERROR] File dump database kosong atau gagal dibuat!" >&2
  exit 1
fi
echo "[INFO] Database dump selesai ($(du -h "$DUMP_FILE" | cut -f1))."

AUTH_INFO_DIR="${DATA_DIR:-$PROJECT_DIR/data}/auth_info"
if [ -d "$AUTH_INFO_DIR" ] && [ "$(ls -A "$AUTH_INFO_DIR")" ]; then
  echo "[INFO] Mengarsipkan auth_info..."
  tar -czf "$TMP_STAGING/auth_info.tar.gz" -C "$(dirname "$AUTH_INFO_DIR")" "$(basename "$AUTH_INFO_DIR")"
fi

RECEIPTS_DIR="${DATA_DIR:-$PROJECT_DIR/data}/receipts"
if [ -d "$RECEIPTS_DIR" ] && [ "$(ls -A "$RECEIPTS_DIR")" ]; then
  echo "[INFO] Mengarsipkan receipts..."
  tar -czf "$TMP_STAGING/receipts.tar.gz" -C "$(dirname "$RECEIPTS_DIR")" "$(basename "$RECEIPTS_DIR")"
fi

GIT_COMMIT="unknown"
if command -v git >/dev/null 2>&1 && [ -d "$PROJECT_DIR/.git" ]; then
  GIT_COMMIT=$(git -C "$PROJECT_DIR" rev-parse --short HEAD 2>/dev/null || echo "unknown")
fi

cat <<EOF > "$TMP_STAGING/metadata.json"
{
  "timestamp": "$TIMESTAMP",
  "database": "$DB_NAME",
  "host": "$DB_HOST",
  "git_commit": "$GIT_COMMIT",
  "created_at": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
}
EOF

BACKUP_FILENAME="asisten_backup_${TIMESTAMP}.tar.gz"
TARGET_DAILY_FILE="$DAILY_DIR/$BACKUP_FILENAME"

tar -czf "$TARGET_DAILY_FILE" -C "$TMP_STAGING" .
echo "[SUCCESS] Backup berhasil dibuat: $TARGET_DAILY_FILE ($(du -h "$TARGET_DAILY_FILE" | cut -f1))"

if [ "$DOW" -eq 7 ] || [ "${1:-}" == "--weekly" ]; then
  cp "$TARGET_DAILY_FILE" "$WEEKLY_DIR/$BACKUP_FILENAME"
  echo "[INFO] Salinan mingguan disimpan di: $WEEKLY_DIR/$BACKUP_FILENAME"
fi

echo "[INFO] Menjalankan rotasi backup..."
find "$DAILY_DIR" -name "asisten_backup_*.tar.gz" -type f | sort -r | tail -n +8 | while read -r old_file; do
  echo "[INFO] Menghapus backup harian lama: $(basename "$old_file")"
  rm -f "$old_file"
done

find "$WEEKLY_DIR" -name "asisten_backup_*.tar.gz" -type f | sort -r | tail -n +5 | while read -r old_file; do
  echo "[INFO] Menghapus backup mingguan lama: $(basename "$old_file")"
  rm -f "$old_file"
done

if [ -n "${RCLONE_REMOTE:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    echo "[INFO] Menyinkronkan backup ke remote rclone: $RCLONE_REMOTE..."
    rclone copy "$BACKUP_DIR" "$RCLONE_REMOTE" --stats-one-line
    echo "[INFO] Sinkronisasi rclone selesai."
  else
    echo "[WARN] RCLONE_REMOTE diatur tetapi binary rclone tidak ditemukan di sistem. Melewati sinkronisasi remote."
  fi
fi

echo "$TARGET_DAILY_FILE"
