#!/usr/bin/env bash
# ==============================================================================
# Skrip Verifikasi Restore Database (Fase 7 - Checkpoint 7A)
# Sesuai 07-fase7-hardening-ops.md.
#
# Membandingkan jumlah baris dan saldo antara database sumber dan database hasil restore.
# Penggunaan:
#   ./scripts/verify-restore.sh [source_db] [restored_db]
# ==============================================================================

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PROJECT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)

SRC_DB="${1:-asisten}"
RESTORE_DB="${2:-asisten_restore_test}"

SQL_FILE="$SCRIPT_DIR/verify-restore.sql"

if [ ! -f "$SQL_FILE" ]; then
  echo "[ERROR] File query tidak ditemukan: $SQL_FILE" >&2
  exit 1
fi

TMP_DIR=$(mktemp -d -t asisten_verify_XXXXXX)
trap 'rm -rf "$TMP_DIR"' EXIT

SRC_OUT="$TMP_DIR/source.txt"
RES_OUT="$TMP_DIR/restored.txt"

run_query() {
  local db="$1"
  local outfile="$2"
  if command -v psql >/dev/null 2>&1; then
    psql -U asisten -d "$db" -t -A -F ',' -f "$SQL_FILE" > "$outfile"
  elif command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -q "asisten-postgres"; then
    docker exec -i asisten-postgres psql -U asisten -d "$db" -t -A -F ',' < "$SQL_FILE" > "$outfile"
  else
    echo "[ERROR] psql atau container asisten-postgres tidak ditemukan!" >&2
    exit 1
  fi
}

echo "[INFO] Mengambil metrik verifikasi dari $SRC_DB..."
run_query "$SRC_DB" "$SRC_OUT"

echo "[INFO] Mengambil metrik verifikasi dari $RESTORE_DB..."
run_query "$RESTORE_DB" "$RES_OUT"

echo "============================================================"
echo "          HASIL PERBANDINGAN DATABASE SOURCE VS RESTORED    "
echo "============================================================"
printf "%-25s | %-15s | %-15s | %-10s\n" "METRIK" "$SRC_DB" "$RESTORE_DB" "STATUS"
echo "------------------------------------------------------------"

MISMATCH=0
while IFS=',' read -r metric src_val; do
  res_val=$(grep "^${metric}," "$RES_OUT" | cut -d',' -f2 || echo "NOT_FOUND")
  if [ "$src_val" == "$res_val" ]; then
    status="✅ MATCH"
  else
    status="❌ DIFF"
    MISMATCH=$((MISMATCH + 1))
  fi
  printf "%-25s | %-15s | %-15s | %-10s\n" "$metric" "$src_val" "$res_val" "$status"
done < "$SRC_OUT"

echo "============================================================"

if [ "$MISMATCH" -eq 0 ]; then
  echo "[SUCCESS] Verifikasi Berhasil: Seluruh tabel dan saldo 100% identik!"
  exit 0
else
  echo "[ERROR] Terdapat $MISMATCH perbedaan antara $SRC_DB dan $RESTORE_DB!" >&2
  exit 1
fi
