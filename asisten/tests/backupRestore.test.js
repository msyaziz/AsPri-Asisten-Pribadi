import { describe, it, expect, afterAll } from 'vitest';
import { execSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

describe('Checkpoint 7A — Backup, Restore & Verifikasi Database', () => {
  let createdBackupPath = '';

  afterAll(() => {

    try {
      execSync('docker exec asisten-postgres psql -U asisten -d postgres -c "DROP DATABASE IF EXISTS asisten_restore_test;"', {
        stdio: 'ignore',
      });
    } catch {}
  });

  it('1. Skrip operasional backup, restore, dan verify-restore tersedia dan executable', () => {
    const scripts = ['backup.sh', 'restore.sh', 'verify-restore.sh', 'verify-restore.sql'];
    for (const s of scripts) {
      const p = path.join(projectRoot, 'scripts', s);
      expect(fs.existsSync(p), `Skrip ${s} harus ada`).toBe(true);
      if (s.endsWith('.sh')) {
        const stat = fs.statSync(p);
        expect(Boolean(stat.mode & 0o111), `Skrip ${s} harus executable`).toBe(true);
      }
    }
  });

  it('2. backup.sh menghasilkan arsip tar.gz berisi database.dump dan metadata.json', () => {
    const backupCmd = `bash "${path.join(projectRoot, 'scripts', 'backup.sh')}"`;
    const output = execSync(backupCmd, { cwd: projectRoot, encoding: 'utf-8' });

    const lines = output.trim().split('\n');
    createdBackupPath = lines[lines.length - 1].trim();

    expect(fs.existsSync(createdBackupPath), `File backup harus ada: ${createdBackupPath}`).toBe(true);
    expect(createdBackupPath).toMatch(/asisten_backup_\d{8}_\d{6}\.tar\.gz$/);

    const listTar = execSync(`tar -ztvf "${createdBackupPath}"`, { encoding: 'utf-8' });
    expect(listTar).toContain('database.dump');
    expect(listTar).toContain('metadata.json');
  });

  it('3. restore.sh berhasil merestore arsip backup ke database asisten_restore_test', () => {
    expect(createdBackupPath).toBeTruthy();
    const restoreCmd = `bash "${path.join(projectRoot, 'scripts', 'restore.sh')}" "${createdBackupPath}" asisten_restore_test`;
    const output = execSync(restoreCmd, { cwd: projectRoot, encoding: 'utf-8' });

    expect(output).toContain('[SUCCESS] Restore database ke asisten_restore_test selesai');
  });

  it('4. verify-restore.sh mengonfirmasi bahwa seluruh baris dan saldo 100% MATCH', () => {
    const verifyCmd = `bash "${path.join(projectRoot, 'scripts', 'verify-restore.sh')}" asisten asisten_restore_test`;
    const output = execSync(verifyCmd, { cwd: projectRoot, encoding: 'utf-8' });

    expect(output).toContain('[SUCCESS] Verifikasi Berhasil: Seluruh tabel dan saldo 100% identik!');
    expect(output).not.toContain('❌ DIFF');
    expect(output).toContain('v_main_balance');
    expect(output).toContain('v_pocket_balance');
  });

  it('5. Rotasi backup membatasi cadangan harian (maksimal 7)', () => {
    const dailyDir = path.join(projectRoot, 'data', 'backups', 'daily');
    if (fs.existsSync(dailyDir)) {
      const files = fs.readdirSync(dailyDir).filter((f) => f.endsWith('.tar.gz'));
      expect(files.length).toBeLessThanOrEqual(7);
    }
  });
});
