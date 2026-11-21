/**
 * Test Checkpoint 6D — Target Tabungan (Savings Goals).
 * Sesuai 06-fase6-fitur-lanjutan.md §6D.
 *
 * Cakupan:
 *   1. addGoal: membuat target baru
 *   2. contributeGoal: kontribusi masuk, progress terupdate akumulatif
 *   3. getGoalProgress: menghitung sum dengan benar, error jika tidak ada
 *   4. listGoals: mengembalikan progress_amount & progress_percent
 *   5. AI intent: "buat target tabungan HP 5jt" → add_goal
 *   6. AI intent: "setor 200rb ke target HP" → contribute_goal
 *   7. REST API: 401 tanpa auth
 *   8. REST API: CRUD lengkap + contribute endpoint
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool } from '../src/db/pool.js';
import { createServer } from '../src/api/server.js';
import { createAdmin } from '../scripts/create-admin.js';
import {
  addGoal,
  contributeGoal,
  getGoalProgress,
  listGoals,
  getGoalById,
} from '../src/services/goals.js';
import { ensureCurrentPeriod } from '../src/services/periods.js';
import { understandMessage } from '../src/ai/understand.js';

describe('Checkpoint 6D — Target Tabungan (Savings Goals)', () => {
  let server;
  let baseUrl;
  let authCookie;
  const testEmail = `test_goal_${Date.now()}@example.com`;
  const testPassword = 'PasswordGoal123!';
  let testGoalId;

  beforeAll(async () => {
    await ensureCurrentPeriod();
    await createAdmin(testEmail, testPassword);

    const app = createServer();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    authCookie = loginRes.headers.get('set-cookie');
  });

  afterAll(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await pool.query("DELETE FROM admin_users WHERE email = $1", [testEmail]);
    // Hapus transaksi kontribusi test, lalu hapus goals test
    await pool.query("DELETE FROM transactions WHERE note LIKE '%TEST_GOAL_6D%' OR note LIKE '%Kontribusi target: TEST_GOAL_6D%'");
    await pool.query("DELETE FROM savings_goals WHERE name LIKE 'TEST_GOAL_6D%'");
  });

  // ─────────────────────────────────────────────
  // 1. addGoal: membuat target tabungan baru
  // ─────────────────────────────────────────────
  it('1. addGoal: membuat target tabungan dengan data valid', async () => {
    const goal = await addGoal({
      name: 'TEST_GOAL_6D - HP Samsung',
      targetAmount: 5_000_000,
      deadline: '2027-06-30',
    });

    expect(goal.id).toBeGreaterThan(0);
    expect(goal.name).toBe('TEST_GOAL_6D - HP Samsung');
    expect(BigInt(goal.target_amount)).toBe(5_000_000n);
    expect(goal.status).toBe('active');
    expect(goal.deadline).not.toBeNull();

    testGoalId = goal.id;
  });

  it('1b. addGoal: menolak target_amount = 0', async () => {
    await expect(addGoal({ name: 'TEST_GOAL_6D - Invalid', targetAmount: 0 })).rejects.toThrow();
  });

  // ─────────────────────────────────────────────
  // 2. contributeGoal: progress terupdate
  // ─────────────────────────────────────────────
  it('2. contributeGoal: kontribusi pertama membuat transaksi keluar dengan goal_id', async () => {
    const result = await contributeGoal({
      goalId: testGoalId,
      amount: 500_000,
      note: 'TEST_GOAL_6D Kontribusi 1',
    });

    expect(result.tx).toBeDefined();
    expect(result.tx.type).toBe('keluar');
    expect(result.tx.goal_id).toBe(testGoalId);
    expect(Number(result.tx.amount)).toBe(500_000);
    expect(result.progress.progressAmount).toBe(500_000n);
    expect(result.progress.progressPercent).toBe(10); // 500k / 5jt = 10%
  });

  it('2b. contributeGoal: kontribusi kedua akumulatif', async () => {
    const result = await contributeGoal({
      goalId: testGoalId,
      amount: 1_000_000,
      note: 'TEST_GOAL_6D Kontribusi 2',
    });

    expect(result.progress.progressAmount).toBe(1_500_000n); // 500k + 1jt
    expect(result.progress.progressPercent).toBe(30); // 1.5jt / 5jt = 30%
  });

  // ─────────────────────────────────────────────
  // 3. getGoalProgress: sum benar, error jika tidak ada
  // ─────────────────────────────────────────────
  it('3. getGoalProgress: mengembalikan progressAmount dan progressPercent yang benar', async () => {
    const progress = await getGoalProgress(testGoalId);
    expect(progress.progressAmount).toBe(1_500_000n);
    expect(progress.progressPercent).toBe(30);
  });

  it('3b. getGoalProgress: melempar error untuk goal_id yang tidak ada', async () => {
    await expect(getGoalProgress(999_999_999)).rejects.toThrow();
  });

  // ─────────────────────────────────────────────
  // 4. listGoals: progress_amount & progress_percent ada
  // ─────────────────────────────────────────────
  it('4. listGoals: mengembalikan list dengan computed progress', async () => {
    const goals = await listGoals({ status: 'active' });

    expect(Array.isArray(goals)).toBe(true);
    const testGoal = goals.find((g) => g.id === testGoalId);
    expect(testGoal).toBeDefined();
    expect(testGoal.progress_amount).toBe(1_500_000n);
    expect(testGoal.progress_percent).toBe(30);
  });

  // ─────────────────────────────────────────────
  // 5. AI intent: add_goal
  // ─────────────────────────────────────────────
  it('5. AI intent: "buat target tabungan HP 5jt" → add_goal', async () => {
    const result = await understandMessage('buat target tabungan HP 5jt');

    expect(result.intent).toBe('target_tabungan');
    expect(result.actions.length).toBeGreaterThan(0);
    const action = result.actions[0];
    expect(action.tool).toBe('add_goal');
    expect(action.args.target_amount).toBe(5_000_000);
  });

  // ─────────────────────────────────────────────
  // 6. AI intent: contribute_goal
  // ─────────────────────────────────────────────
  it('6. AI intent: "setor 200rb ke target HP" → contribute_goal', async () => {
    const result = await understandMessage('setor 200rb ke target HP');

    expect(result.intent).toBe('target_tabungan');
    expect(result.actions.length).toBeGreaterThan(0);
    const action = result.actions[0];
    expect(action.tool).toBe('contribute_goal');
    expect(action.args.amount).toBe(200_000);
  });

  // ─────────────────────────────────────────────
  // 7. REST API: 401 tanpa auth
  // ─────────────────────────────────────────────
  it('7. REST API: GET /api/goals tanpa auth → 401', async () => {
    const res = await fetch(`${baseUrl}/api/goals`);
    expect(res.status).toBe(401);
  });

  // ─────────────────────────────────────────────
  // 8. REST API: CRUD + contribute
  // ─────────────────────────────────────────────
  it('8. REST API: alur CRUD lengkap + contribute', async () => {
    const headers = {
      'Content-Type': 'application/json',
      Cookie: authCookie,
      Origin: baseUrl,
    };

    // 8.1 POST /api/goals — buat goal baru
    const postRes = await fetch(`${baseUrl}/api/goals`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'TEST_GOAL_6D - API', target_amount: 2_000_000 }),
    });
    expect(postRes.status).toBe(201);
    const postBody = await postRes.json();
    expect(postBody.ok).toBe(true);
    const apiGoalId = postBody.data.id;
    expect(apiGoalId).toBeGreaterThan(0);

    // 8.2 GET /api/goals — daftar
    const listRes = await fetch(`${baseUrl}/api/goals`, { headers });
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.ok).toBe(true);
    expect(Array.isArray(listBody.data)).toBe(true);

    // 8.3 GET /api/goals/:id — detail + progress
    const detailRes = await fetch(`${baseUrl}/api/goals/${apiGoalId}`, { headers });
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json();
    expect(detailBody.data.id).toBe(apiGoalId);
    expect(detailBody.data.progress_amount).toBeDefined();
    expect(detailBody.data.progress_percent).toBeDefined();

    // 8.4 POST /api/goals/:id/contribute — kontribusi
    const contribRes = await fetch(`${baseUrl}/api/goals/${apiGoalId}/contribute`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ amount: 400_000, note: 'TEST_GOAL_6D Kontribusi API' }),
    });
    expect(contribRes.status).toBe(201);
    const contribBody = await contribRes.json();
    expect(contribBody.ok).toBe(true);
    expect(contribBody.data.progress_amount).toBe(400_000);
    expect(contribBody.data.progress_percent).toBe(20); // 400k / 2jt = 20%

    // 8.5 PATCH /api/goals/:id — update
    const patchRes = await fetch(`${baseUrl}/api/goals/${apiGoalId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: 'TEST_GOAL_6D - Updated' }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = await patchRes.json();
    expect(patchBody.ok).toBe(true);
    expect(patchBody.data.name).toBe('TEST_GOAL_6D - Updated');

    // 8.6 DELETE /api/goals/:id — soft delete
    const delRes = await fetch(`${baseUrl}/api/goals/${apiGoalId}`, {
      method: 'DELETE',
      headers,
    });
    expect(delRes.status).toBe(200);
    const delBody = await delRes.json();
    expect(delBody.ok).toBe(true);

    // Verifikasi soft-deleted
    const goalAfterDel = await getGoalById(apiGoalId);
    expect(goalAfterDel).toBeNull();
  });
});
