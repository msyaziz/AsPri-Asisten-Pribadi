import { pool } from '../db/pool.js';

export async function getActivePockets(client = pool) {
  const res = await client.query(
    'SELECT * FROM pockets WHERE is_active = TRUE ORDER BY sort_order, id'
  );
  return res.rows;
}

export async function getPocketByName(name, client = pool) {
  if (!name) return null;
  const res = await client.query(
    'SELECT * FROM pockets WHERE LOWER(name) = LOWER($1)',
    [name.trim()]
  );
  return res.rows[0] || null;
}

export async function getPocketById(id, client = pool) {
  const res = await client.query('SELECT * FROM pockets WHERE id = $1', [id]);
  return res.rows[0] || null;
}

export async function getPocketBalances(periodId, client = pool) {
  const res = await client.query(
    `SELECT
       v.period_id, v.pocket_id, v.pocket_name,
       p.rollover_mode,
       p.is_active,
       p.sort_order,
       pp.alloc_percent,
       v.rollover_in::bigint, v.alloc_amount::bigint,
       v.income_direct::bigint, v.transfer_in::bigint,
       v.transfer_out::bigint, v.spent::bigint,
       v.balance::bigint
     FROM v_pocket_balance v
     JOIN pockets p ON p.id = v.pocket_id
     JOIN period_pockets pp ON pp.period_id = v.period_id AND pp.pocket_id = v.pocket_id
     WHERE v.period_id = $1
     ORDER BY p.sort_order, v.pocket_id`,
    [periodId]
  );
  return res.rows.map((r) => ({
    periodId: r.period_id,
    pocketId: r.pocket_id,
    pocketName: r.pocket_name,
    rolloverMode: r.rollover_mode,
    isActive: r.is_active,
    sortOrder: r.sort_order,
    allocPercent:
      r.alloc_percent !== null && r.alloc_percent !== undefined
        ? Number(r.alloc_percent)
        : null,
    rolloverIn: BigInt(r.rollover_in),
    allocAmount: BigInt(r.alloc_amount),
    incomeDirect: BigInt(r.income_direct),
    transferIn: BigInt(r.transfer_in),
    transferOut: BigInt(r.transfer_out),
    spent: BigInt(r.spent),
    balance: BigInt(r.balance),
  }));
}

export async function getPocketBalance(periodId, pocketId, client = pool) {
  const res = await client.query(
    `SELECT
       period_id, pocket_id, pocket_name,
       rollover_in::bigint, alloc_amount::bigint,
       income_direct::bigint, transfer_in::bigint,
       transfer_out::bigint, spent::bigint,
       balance::bigint
     FROM v_pocket_balance
     WHERE period_id = $1 AND pocket_id = $2`,
    [periodId, pocketId]
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    periodId: r.period_id,
    pocketId: r.pocket_id,
    pocketName: r.pocket_name,
    rolloverIn: BigInt(r.rollover_in),
    allocAmount: BigInt(r.alloc_amount),
    incomeDirect: BigInt(r.income_direct),
    transferIn: BigInt(r.transfer_in),
    transferOut: BigInt(r.transfer_out),
    spent: BigInt(r.spent),
    balance: BigInt(r.balance),
  };
}

export async function createPocket(
  nameOrObj,
  rolloverMode = 'carry',
  sortOrder = 0,
  _isSavingsGoal = false,
  client = pool
) {
  let name, rm, so;
  if (typeof nameOrObj === 'object' && nameOrObj !== null) {
    name = nameOrObj.name;
    rm = nameOrObj.rolloverMode || rolloverMode;
    so = nameOrObj.sortOrder !== undefined ? nameOrObj.sortOrder : sortOrder;
    if (nameOrObj.client) client = nameOrObj.client;
  } else {
    name = nameOrObj;
    rm = rolloverMode;
    so = sortOrder;
  }
  const trimmed = name.trim();
  const res = await client.query(
    `INSERT INTO pockets (name, sort_order, rollover_mode)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [trimmed, so, rm]
  );
  const pocket = res.rows[0];

  const openPeriods = await client.query("SELECT id FROM periods WHERE status = 'open'");
  for (const pr of openPeriods.rows) {
    await client.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount, rollover_in)
       VALUES ($1, $2, 0, 0, 0)
       ON CONFLICT (period_id, pocket_id) DO NOTHING`,
      [pr.id, pocket.id]
    );
  }

  return pocket;
}

export async function renamePocket(id, newName, client = pool) {
  const res = await client.query(
    'UPDATE pockets SET name = $1 WHERE id = $2 RETURNING *',
    [newName.trim(), id]
  );
  if (res.rows.length === 0) {
    throw new Error(`Kantong dengan ID ${id} tidak ditemukan.`);
  }
  return res.rows[0];
}

export async function setPocketActive(id, isActive, client = pool) {
  const res = await client.query(
    'UPDATE pockets SET is_active = $1 WHERE id = $2 RETURNING *',
    [isActive, id]
  );
  if (res.rows.length === 0) {
    throw new Error(`Kantong dengan ID ${id} tidak ditemukan.`);
  }
  return res.rows[0];
}

export async function setRolloverMode(idOrName, mode, client = pool) {
  if (mode !== 'carry' && mode !== 'return') {
    throw new Error(`Mode rollover tidak valid: ${mode}. Gunakan 'carry' atau 'return'.`);
  }

  let res;
  if (typeof idOrName === 'number') {
    res = await client.query(
      'UPDATE pockets SET rollover_mode = $1 WHERE id = $2 RETURNING *',
      [mode, idOrName]
    );
  } else {
    res = await client.query(
      'UPDATE pockets SET rollover_mode = $1 WHERE LOWER(name) = LOWER($2) RETURNING *',
      [mode, idOrName.trim()]
    );
  }

  if (res.rows.length === 0) {
    throw new Error(`Kantong '${idOrName}' tidak ditemukan.`);
  }
  return res.rows[0];
}

export async function updatePocket(id, patch, client = pool) {
  const updates = [];
  const values = [];

  if (patch.name !== undefined) {
    values.push(patch.name.trim());
    updates.push(`name = $${values.length}`);
  }
  if (patch.isActive !== undefined) {
    values.push(Boolean(patch.isActive));
    updates.push(`is_active = $${values.length}`);
  }
  if (patch.sortOrder !== undefined) {
    values.push(Number(patch.sortOrder));
    updates.push(`sort_order = $${values.length}`);
  }
  if (patch.rolloverMode !== undefined) {
    if (patch.rolloverMode !== 'carry' && patch.rolloverMode !== 'return') {
      throw new Error(`Mode rollover tidak valid: ${patch.rolloverMode}`);
    }
    values.push(patch.rolloverMode);
    updates.push(`rollover_mode = $${values.length}`);
  }

  if (updates.length === 0) {
    return getPocketById(id, client);
  }

  values.push(id);
  const sql = `UPDATE pockets SET ${updates.join(', ')} WHERE id = $${values.length} RETURNING *`;
  const res = await client.query(sql, values);
  if (res.rows.length === 0) {
    throw new Error(`Kantong dengan ID ${id} tidak ditemukan.`);
  }
  return res.rows[0];
}

export async function setAllocations(periodId, items, client = pool) {

  const existingRes = await client.query(
    `SELECT pp.pocket_id, p.name AS pocket_name, pp.alloc_percent, pp.alloc_amount
     FROM period_pockets pp
     JOIN pockets p ON p.id = pp.pocket_id
     WHERE pp.period_id = $1`,
    [periodId]
  );

  const pocketMap = new Map();
  for (const row of existingRes.rows) {
    pocketMap.set(row.pocket_id, {
      id: row.pocket_id,
      name: row.pocket_name,
      percent: parseFloat(row.alloc_percent) || 0,
      amount: BigInt(row.alloc_amount || 0),
    });
  }

  for (const item of items) {
    let pocketId = item.pocketId;
    if (!pocketId && item.pocketName) {
      const p = await getPocketByName(item.pocketName, client);
      if (!p) throw new Error(`Kantong '${item.pocketName}' tidak ditemukan.`);
      pocketId = p.id;
    }

    if (!pocketMap.has(pocketId)) {

      const p = await getPocketById(pocketId, client);
      if (!p) throw new Error(`Kantong dengan ID ${pocketId} tidak ditemukan.`);
      pocketMap.set(pocketId, {
        id: pocketId,
        name: p.name,
        percent: 0,
        amount: 0n,
      });
    }

    const target = pocketMap.get(pocketId);
    if (item.percent !== undefined && item.percent !== null) {
      target.percent = parseFloat(item.percent);
    }
    if (item.amount !== undefined && item.amount !== null) {
      target.amount = BigInt(Math.round(item.amount));
    }
  }

  let totalPercent = 0;
  for (const p of pocketMap.values()) {
    totalPercent += p.percent;
  }

  if (totalPercent > 100.001) {
    throw new Error(
      `Total alokasi melebihi 100% (saat ini ${totalPercent.toFixed(1)}%). Harap kurangi persentase.`
    );
  }

  const incomeRes = await client.query(
    `SELECT COALESCE(SUM(amount), 0) AS total
     FROM transactions
     WHERE period_id = $1 AND is_monthly_income = TRUE AND deleted_at IS NULL`,
    [periodId]
  );
  const totalMonthlyIncome = BigInt(incomeRes.rows[0].total || 0);

  const updatedPockets = [];
  for (const p of pocketMap.values()) {
    let allocAmount = p.amount;
    if (p.percent > 0 && totalMonthlyIncome > 0n) {

      allocAmount = (BigInt(Math.floor(p.percent * 100)) * totalMonthlyIncome) / 10000n;
    }

    await client.query(
      `INSERT INTO period_pockets (period_id, pocket_id, alloc_percent, alloc_amount)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (period_id, pocket_id)
       DO UPDATE SET alloc_percent = $3, alloc_amount = $4`,
      [periodId, p.id, p.percent, allocAmount.toString()]
    );

    updatedPockets.push({
      pocketId: p.id,
      pocketName: p.name,
      allocPercent: p.percent,
      allocAmount,
    });
  }

  return {
    updatedPockets,
    totalPercent,
  };
}
