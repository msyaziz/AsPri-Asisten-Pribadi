/**
 * Eksekutor Tool Keuangan (Fase 2) + Agenda (Fase 4).
 * Sesuai prd.md §12.1-12.4, §8.3-8.7, §8.11
 */

import { pool } from '../db/pool.js';
import { ensureCurrentPeriod, getMainBalance, getTotalMoney } from '../services/periods.js';
import {
  getActivePockets,
  getPocketByName,
  getPocketBalance,
  getPocketBalances,
  createPocket,
  renamePocket,
  setPocketActive,
  setRolloverMode,
  setAllocations,
} from '../services/pockets.js';
import { addTransaction, setMonthlyIncome } from '../services/transactions.js';
import { transferBetweenPockets } from '../services/transfers.js';
import { createPendingAction } from '../services/pendingActions.js';
import { formatRupiah, extractRupiah } from '../utils/rupiah.js';
import { findCategoryByRule, getCategories, getCategoryByName } from '../services/categories.js';
import {
  getSpendingReport,
  getIncomeReport,
  listTransactionsReport,
  getMonthlyFinancialReport,
} from '../services/reports.js';
import { respondToDataQuery } from '../ai/respond.js';
import { logger } from '../utils/logger.js';
// Fase 4: Agenda
import { addEvent, completeTask, listEvents } from '../services/events.js';
import { addNote, searchNotes } from '../services/notes.js';
import { formatWib } from '../utils/time.js';
// Fase 6: Hutang/Piutang & Tagihan
import { addDebt, payDebt, getDebts } from '../services/debts.js';
import { addBill, listBills } from '../services/bills.js';
// Fase 6D: Target Tabungan
import { addGoal, contributeGoal, listGoals, getGoalProgress, getGoalByName } from '../services/goals.js';

/**
 * Memeriksa apakah sebuah aksi memerlukan konfirmasi pengguna via pending_actions.
 * Kriteria: nominal >= Rp 1.000.000, confidence < 0.7, nominal AI ≠ regex parser.
 * @param {object} action
 * @param {number} confidence
 * @param {string} originalText
 * @returns {{ needsConfirm: boolean, reason: string|null }}
 */
function checkNeedsConfirmation(action, confidence, originalText) {
  const tool = action.tool;
  const args = action.args;

  // Untuk add_transaction dengan confidence < 0.6, serahkan ke Lapis 3 (pilih_kategori)
  if (tool === 'add_transaction' && confidence < 0.6) {
    return { needsConfirm: false, reason: null };
  }

  // 1. Confidence AI rendah (< 0.7)
  if (confidence < 0.7) {
    return {
      needsConfirm: true,
      reason: 'Keyakinan AI terhadap pesan di bawah ambang batas (confidence < 0.7).',
    };
  }

  // 2. Cross-check nominal jika action add_transaction
  if (tool === 'add_transaction' && args.amount) {
    const aiAmount = Number(args.amount);

    // Cek ambang transaksi besar (>= Rp 1.000.000)
    if (aiAmount >= 1_000_000) {
      return {
        needsConfirm: true,
        reason: `Nominal transaksi ${formatRupiah(aiAmount)} cukup besar (≥ Rp 1.000.000).`,
      };
    }

    // Cek kecocokan nominal dengan regex extractor
    const extracted = extractRupiah(originalText);
    if (extracted.length > 0 && !extracted.includes(aiAmount)) {
      return {
        needsConfirm: true,
        reason: `Nominal hasil AI (${formatRupiah(aiAmount)}) berbeda dengan pembacaan teks (${extracted.map(formatRupiah).join(', ')}).`,
      };
    }
  }

  return { needsConfirm: false, reason: null };
}

/**
 * Eksekusi satu aksi tool yang dipilih oleh AI atau dikonfirmasi dari pending_actions.
 * @param {object} action { tool: string, args: object }
 * @param {object} context
 * @param {string} context.messageText
 * @param {number} [context.confidence=1.0]
 * @param {string} [context.waMessageId]
 * @param {string} [context.botReplyId]
 * @param {boolean} [context.skipConfirmation=false]
 * @returns {Promise<{ status: 'executed'|'pending', reply: string, data?: any }>}
 */
export async function executeTool(action, context = {}) {
  const {
    messageText = '',
    confidence = 1.0,
    waMessageId = null,
    botReplyId = null,
    skipConfirmation = false,
    periodId = null,
    client = pool,
  } = context;

  const db = client || pool;
  const currentPeriod = periodId ? { id: periodId } : await ensureCurrentPeriod(db);

  // 1. Cek apakah aksi memerlukan konfirmasi (jika belum dilewati lewat "ya")
  if (!skipConfirmation) {
    const { needsConfirm, reason } = checkNeedsConfirmation(action, confidence, messageText);
    if (needsConfirm) {
      const pa = await createPendingAction({
        type: 'konfirmasi_aksi',
        payload: { action, context: { ...context, skipConfirmation: true } },
        waMessageId,
        botReplyId,
        timeoutMinutes: 10,
      });

      let confirmDesc = 'aksi ini';
      if (action.tool === 'add_transaction') {
        confirmDesc = `${action.args.type === 'keluar' ? 'pengeluaran' : 'pemasukan'} senilai ${formatRupiah(action.args.amount)}${action.args.note ? ' untuk ' + action.args.note : ''}`;
      } else if (action.tool === 'set_monthly_income') {
        confirmDesc = `uang bulanan sebesar ${formatRupiah(action.args.amount)}`;
      } else if (action.tool === 'transfer_between_pockets') {
        confirmDesc = `transfer ${formatRupiah(action.args.amount)} dari ${action.args.from || 'Saldo Utama'} ke ${action.args.to || 'Saldo Utama'}`;
      }

      return {
        status: 'pending',
        reply:
          `⚠️ *Perlu Konfirmasi*\n${reason}\n\n` +
          `Apakah kamu yakin ingin mencatat ${confirmDesc}?\n` +
          `Balas *ya* untuk lanjut, atau *tidak* untuk batalkan (berlaku 10 menit).`,
        data: pa,
      };
    }
  }

  // 2. Eksekusi tool sesuai nama tool
  switch (action.tool) {
    case 'add_transaction': {
      const {
        type = 'keluar',
        amount,
        category: catName,
        categoryId: directCatId,
        pocketId: directPocketId,
        pocket: pocketName,
        note,
        date,
      } = action.args;

      let categoryId = directCatId || null;
      let pocketId = directPocketId || null;

      // Cari kategori dari catName jika belum ada ID
      if (!categoryId && catName) {
        const cat = await getCategoryByName(catName);
        if (cat) {
          categoryId = cat.id;
          pocketId = pocketId || cat.default_pocket_id;
        }
      }

      // Jika kategori belum ketemu, cek aturan kata kunci (category_rules)
      if (!categoryId) {
        const ruleMatch = await findCategoryByRule(note || messageText);
        if (ruleMatch) {
          categoryId = ruleMatch.categoryId;
          pocketId = pocketId || ruleMatch.defaultPocketId;
        }
      }

      // Lapis 3: Tanya Pengguna (confidence < 0.6 atau kategori tidak ditemukan)
      if (!skipConfirmation && (!categoryId || confidence < 0.6)) {
        const activeCategories = await getCategories({
          activeOnly: true,
          type: type === 'masuk' ? 'masuk' : 'keluar',
        });

        if (activeCategories.length > 0) {
          const pa = await createPendingAction({
            type: 'pilih_kategori',
            payload: {
              action: {
                ...action,
                args: { ...action.args, type, amount, note, date },
              },
              context: { ...context, skipConfirmation: true },
              categories: activeCategories.map((c) => ({
                id: c.id,
                name: c.name,
                default_pocket_id: c.default_pocket_id,
                default_pocket_name: c.default_pocket_name,
              })),
            },
            waMessageId,
            botReplyId,
            timeoutMinutes: 10,
          });

          const catListStr = activeCategories
            .map((c, i) => `${i + 1}. ${c.name}${c.default_pocket_name ? ' (' + c.default_pocket_name + ')' : ''}`)
            .join('\n');

          const desc = `${type === 'keluar' ? 'Pengeluaran' : 'Pemasukan'} ${formatRupiah(amount)}${note ? ' (' + note + ')' : ''}`;

          return {
            status: 'pending',
            reply:
              `❓ *Pilih Kategori*\n` +
              `Untuk transaksi: ${desc}\n\n` +
              `Silakan balas dengan nomor kategori:\n${catListStr}\n\n` +
              `Atau ketik *batal* untuk membatalkan.`,
            data: pa,
          };
        }
      }

      // Jika ada nama kantong eksplisit di argumen, gunakan kantong itu
      if (pocketName) {
        const p = await getPocketByName(pocketName, db);
        if (p) pocketId = p.id;
      }

      const tx = await addTransaction(
        {
          periodId: currentPeriod.id,
          type,
          amount,
          categoryId,
          pocketId,
          note,
          txDate: date || undefined,
          waMessageId,
          botReplyId,
          source: action.args.source || 'teks',
          receiptId: action.args.receiptId || null,
          goalId: action.args.goalId || null,
        },
        db
      );

      // Ambil saldo kantong setelah transaksi untuk balasan template
      let pocketInfo = '';
      if (pocketId) {
        const pBal = await getPocketBalance(currentPeriod.id, pocketId, db);
        if (pBal) {
          pocketInfo = `\nSisa kantong *${pBal.pocketName}*: ${formatRupiah(pBal.balance)}`;
          if (pBal.balance < 0n) {
            pocketInfo += ' ⚠️ *(Kantong overspent/minus)*';
          }
        }
      } else {
        const mainBal = await getMainBalance(currentPeriod.id, db);
        pocketInfo = `\nSisa *Saldo Utama*: ${formatRupiah(mainBal)}`;
      }

      const typeLabel = type === 'keluar' ? 'Pengeluaran' : 'Pemasukan';
      const noteLabel = note ? ` (${note})` : '';
      return {
        status: 'executed',
        reply: `✅ *${typeLabel} Berhasil Dicatat*\nNominal: ${formatRupiah(amount)}${noteLabel}${pocketInfo}`,
        data: tx,
      };
    }

    case 'set_monthly_income': {
      const { amount, mode } = action.args;
      const res = await setMonthlyIncome(
        {
          periodId: currentPeriod.id,
          amount,
          mode: mode || 'tambah',
          waMessageId,
          botReplyId,
        },
        db
      );

      const allocLines = res.allocations
        .filter((a) => a.percent > 0)
        .map((a) => `• *${a.pocketName}* (${a.percent}%): ${formatRupiah(a.allocAmount)}`);

      return {
        status: 'executed',
        reply:
          `✅ *Uang Bulanan Berhasil Dicatat*\n` +
          `Nominal: ${formatRupiah(amount)}\n\n` +
          `*Pembagian Alokasi Kantong:*\n` +
          (allocLines.length > 0 ? allocLines.join('\n') : '• (Belum ada persentase alokasi)') +
          `\n\n🏦 *Saldo Utama:* ${formatRupiah(res.mainBalance)}` +
          `\n💰 *Total Uang:* ${formatRupiah(res.totalMoney.grandTotal)}`,
        data: res,
      };
    }

    case 'set_allocation': {
      const { items } = action.args;
      const res = await setAllocations(
        currentPeriod.id,
        items.map((i) => ({ pocketName: i.pocket, percent: i.percent, amount: i.amount })),
        db
      );

      const lines = res.updatedPockets
        .filter((p) => p.allocPercent > 0)
        .map((p) => `• *${p.pocketName}*: ${p.allocPercent}% (${formatRupiah(p.allocAmount)})`);

      return {
        status: 'executed',
        reply:
          `✅ *Alokasi Kantong Diterapkan* (Total: ${res.totalPercent}%):\n` +
          lines.join('\n'),
        data: res,
      };
    }

    case 'transfer_between_pockets': {
      const { from, to, amount, note } = action.args;

      let fromPocketId = null;
      let toPocketId = null;

      if (from && from.toLowerCase() !== 'utama') {
        const p = await getPocketByName(from, db);
        if (!p) throw new Error(`Kantong asal '${from}' tidak ditemukan.`);
        fromPocketId = p.id;
      }

      if (to && to.toLowerCase() !== 'utama') {
        const p = await getPocketByName(to, db);
        if (!p) throw new Error(`Kantong tujuan '${to}' tidak ditemukan.`);
        toPocketId = p.id;
      }

      try {
        const res = await transferBetweenPockets(
          {
            periodId: currentPeriod.id,
            fromPocketId,
            toPocketId,
            amount,
            note,
            botReplyId,
          },
          db
        );

        return {
          status: 'executed',
          reply:
            `✅ *Transfer Berhasil*\n` +
            `Pindah ${formatRupiah(amount)} dari *${res.fromName}* ke *${res.toName}*.\n\n` +
            `• Sisa ${res.fromName}: ${formatRupiah(res.fromBalanceAfter)}\n` +
            `• Sisa ${res.toName}: ${formatRupiah(res.toBalanceAfter)}`,
          data: res,
        };
      } catch (err) {
        return {
          status: 'executed',
          reply: `❌ Transfer ditolak: ${err.message}`,
        };
      }
    }

    case 'create_pocket': {
      const { name, rollover_mode } = action.args;
      const pocket = await createPocket({ name, rolloverMode: rollover_mode || 'carry' });
      return {
        status: 'executed',
        reply: `✅ Kantong baru *${pocket.name}* berhasil dibuat dengan mode rollover *${pocket.rollover_mode}*.`,
        data: pocket,
      };
    }

    case 'rename_pocket': {
      const { old_name, new_name } = action.args;
      const p = await getPocketByName(old_name);
      if (!p) throw new Error(`Kantong '${old_name}' tidak ditemukan.`);
      const updated = await renamePocket(p.id, new_name);
      return {
        status: 'executed',
        reply: `✅ Kantong *${old_name}* berhasil diubah namanya menjadi *${updated.name}*.`,
        data: updated,
      };
    }

    case 'set_pocket_active': {
      const { name, is_active } = action.args;
      const p = await getPocketByName(name, db);
      if (!p) throw new Error(`Kantong '${name}' tidak ditemukan.`);
      const updated = await setPocketActive(p.id, is_active, db);
      return {
        status: 'executed',
        reply: `✅ Kantong *${name}* sekarang ${updated.is_active ? 'aktif' : 'dinonaktifkan'}.`,
        data: updated,
      };
    }

    case 'set_rollover_mode': {
      const { pocket: pocketName, mode } = action.args;
      const updated = await setRolloverMode(pocketName, mode);
      const modeDesc = mode === 'carry' ? 'dibawa ke bulan depan' : 'dikembalikan ke saldo utama';
      return {
        status: 'executed',
        reply: `✅ Mode rollover kantong *${updated.name}* diatur ke *${modeDesc}* (${mode}).`,
        data: updated,
      };
    }

    // ---------- Tool Baca / Tanya Data (Fase 3 & prd.md §12.4) ----------
    case 'get_total_money': {
      const data = await getTotalMoney(currentPeriod.id);
      const pockets = await getPocketBalances(currentPeriod.id);
      const safeData = {
        grandTotal: Number(data.grandTotal),
        mainBalance: Number(data.mainBalance),
        pocketTotal: Number(data.pocketTotal),
        pockets: pockets.map((p) => ({
          name: p.name,
          balance: Number(p.currentBalance),
        })),
      };
      const reply = await respondToDataQuery({
        question: messageText || 'Total uang saya berapa?',
        data: safeData,
      });
      return { status: 'executed', reply, data: safeData };
    }

    case 'get_pocket_balance': {
      const pocketName = action.args?.pocket;
      let safeData;
      if (pocketName) {
        const p = await getPocketByName(pocketName);
        if (!p) throw new Error(`Kantong '${pocketName}' tidak ditemukan.`);
        const bal = await getPocketBalance(currentPeriod.id, p.id);
        safeData = { name: p.name, balance: Number(bal) };
      } else {
        const pockets = await getPocketBalances(currentPeriod.id);
        safeData = pockets.map((p) => ({
          name: p.name,
          balance: Number(p.currentBalance),
          rolloverMode: p.rolloverMode,
        }));
      }
      const reply = await respondToDataQuery({
        question: messageText || 'Berapa saldo kantong?',
        data: safeData,
      });
      return { status: 'executed', reply, data: safeData };
    }

    case 'get_main_balance': {
      const bal = await getMainBalance(currentPeriod.id);
      const safeData = { mainBalance: Number(bal) };
      const reply = await respondToDataQuery({
        question: messageText || 'Berapa saldo utama saya?',
        data: safeData,
      });
      return { status: 'executed', reply, data: safeData };
    }

    case 'get_spending': {
      const data = await getSpendingReport({
        range: action.args?.range,
        dateFrom: action.args?.date_from,
        dateTo: action.args?.date_to,
        category: action.args?.category,
        pocket: action.args?.pocket,
      });
      const reply = await respondToDataQuery({
        question: messageText || 'Berapa pengeluaran saya?',
        data,
      });
      return { status: 'executed', reply, data };
    }

    case 'get_income': {
      const data = await getIncomeReport({
        range: action.args?.range,
        dateFrom: action.args?.date_from,
        dateTo: action.args?.date_to,
      });
      const reply = await respondToDataQuery({
        question: messageText || 'Berapa pemasukan saya?',
        data,
      });
      return { status: 'executed', reply, data };
    }

    case 'list_transactions': {
      const data = await listTransactionsReport({
        range: action.args?.range,
        dateFrom: action.args?.date_from,
        dateTo: action.args?.date_to,
        limit: action.args?.limit,
        type: action.args?.type,
        pocket: action.args?.pocket,
        category: action.args?.category,
      });
      const reply = await respondToDataQuery({
        question: messageText || 'Daftar transaksi saya',
        data,
      });
      return { status: 'executed', reply, data };
    }

    case 'get_monthly_report': {
      const data = await getMonthlyFinancialReport({
        year: action.args?.year,
        month: action.args?.month,
      });
      const reply = await respondToDataQuery({
        question: messageText || 'Laporan bulanan saya',
        data,
      });
      return { status: 'executed', reply, data };
    }

    // ---- Fase 4: Agenda Tools ----

    case 'add_event': {
      const { kind = 'event', title, starts_at, ends_at, recurrence, remind_offsets } = action.args;
      if (!title) throw new Error('Judul event wajib diisi.');
      if (!starts_at) throw new Error('Waktu mulai (starts_at) wajib diisi.');

      const id = await addEvent(
        {
          kind,
          title,
          startsAt: starts_at,
          endsAt: ends_at,
          recurrence,
          remindOffsets: remind_offsets,
        },
        { botReplyId }
      );

      const kindLabel = kind === 'task' ? 'Tugas' : 'Jadwal';
      const timeStr = formatWib(starts_at, 'dd LLL yyyy, HH:mm');
      return {
        status: 'executed',
        reply:
          `✅ *${kindLabel} Berhasil Ditambahkan*\n` +
          `📌 ${title}\n` +
          `🕐 ${timeStr} WIB` +
          (recurrence ? `\n🔁 Berulang: ${recurrence}` : ''),
        data: { id },
      };
    }

    case 'complete_task': {
      const { event_id, title } = action.args;
      if (!event_id && !title) throw new Error('event_id atau title wajib diisi.');

      let taskId = event_id;
      if (!taskId && title) {
        // Cari berdasarkan judul
        const res = await pool.query(
          "SELECT id FROM events WHERE kind='task' AND status='open' AND title ILIKE $1 LIMIT 1",
          [`%${title}%`]
        );
        if (res.rowCount === 0) throw new Error(`Tugas "${title}" tidak ditemukan.`);
        taskId = res.rows[0].id;
      }

      await completeTask(taskId, { botReplyId });
      return {
        status: 'executed',
        reply: `✅ Tugas *${title || `#${taskId}`}* ditandai selesai.`,
        data: { event_id: taskId },
      };
    }

    case 'add_note': {
      const { content, tags, note_date } = action.args;
      if (!content) throw new Error('Isi catatan (content) wajib diisi.');

      const id = await addNote(
        {
          content,
          tags: tags || [],
          noteDate: note_date,
        },
        { botReplyId }
      );

      return {
        status: 'executed',
        reply: `📝 *Catatan Disimpan* (ID: ${id})\n"${content.substring(0, 80)}${content.length > 80 ? '…' : ''}"`,
        data: { id },
      };
    }

    case 'list_events': {
      const { kind, status = 'open', date } = action.args;
      const rows = await listEvents({ kind, status, date });
      const reply = await respondToDataQuery({
        question: messageText || 'Daftar jadwal saya',
        data: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          title: r.title,
          starts_at: formatWib(r.starts_at, 'dd LLL yyyy, HH:mm'),
          status: r.status,
        })),
      });
      return { status: 'executed', reply, data: rows };
    }

    case 'search_notes': {
      const { keyword } = action.args;
      if (!keyword) throw new Error('Kata kunci pencarian wajib diisi.');
      const rows = await searchNotes(keyword);
      const reply = await respondToDataQuery({
        question: messageText || `Cari catatan: ${keyword}`,
        data: rows,
      });
      return { status: 'executed', reply, data: rows };
    }

    // ---- Fase 6: Hutang & Piutang ----

    case 'add_debt': {
      const { person, direction, amount, due_date, note, affect_balance, pocket } = action.args;
      let pocketId = null;
      if (pocket) {
        const p = await getPocketByName(pocket);
        pocketId = p?.id || null;
      }
      const debt = await addDebt({
        person,
        direction,
        amount,
        dueDate: due_date,
        affectBalance: Boolean(affect_balance),
        pocketId,
        note,
        botReplyId,
      });
      const dirLabel = direction === 'hutang' ? 'Hutang ke' : 'Piutang dari';
      const amountStr = formatRupiah(debt.amount);
      const dueStr = debt.due_date ? `\n📅 Jatuh Tempo: ${formatWib(debt.due_date, 'dd LLL yyyy')}` : '';
      const balanceStr = affect_balance ? '\n💡 Saldo keuangan telah disesuaikan.' : '\n(Tidak mempengaruhi saldo kantong)';
      return {
        status: 'executed',
        reply: `📌 *Catatan ${direction === 'hutang' ? 'Hutang' : 'Piutang'} Tersimpan*\n👤 ${dirLabel}: ${person}\n💵 Nominal: ${amountStr}${dueStr}${balanceStr}`,
        data: debt,
      };
    }

    case 'pay_debt': {
      const { id, person, amount, affect_balance, pocket } = action.args;
      let pocketId = null;
      if (pocket) {
        const p = await getPocketByName(pocket);
        pocketId = p?.id || null;
      }
      const result = await payDebt({
        id,
        person,
        amount,
        affectBalance: Boolean(affect_balance),
        pocketId,
        botReplyId,
      });
      const paidStr = formatRupiah(result.paymentAmount);
      const statusStr = result.isPaidOff ? '✅ *LUNAS*' : `Sisa: ${formatRupiah(result.remaining)}`;
      const balanceStr = affect_balance ? '\n💡 Saldo keuangan telah disesuaikan.' : '';
      return {
        status: 'executed',
        reply: `💵 *Pembayaran ${result.direction === 'hutang' ? 'Hutang' : 'Piutang'} Dicatat*\n👤 Pihak: ${result.person}\n💰 Dibayar: ${paidStr}\n📊 Status: ${statusStr}${balanceStr}`,
        data: result,
      };
    }

    case 'get_debts': {
      const { direction, status, person } = action.args || {};
      const res = await getDebts({ direction, status: status || 'open', person });
      const reply = await respondToDataQuery({
        question: messageText || 'Daftar hutang piutang saya',
        data: res,
      });
      return { status: 'executed', reply, data: res };
    }

    // ---- Fase 6C: Tagihan Berulang ----

    case 'add_recurring_bill': {
      const { name, amount, day_of_month, category, pocket, remind_days_before, auto_post } = action.args;
      let categoryId = null;
      if (category) {
        const c = await getCategoryByName(category);
        categoryId = c?.id || null;
      }
      let pocketId = null;
      if (pocket) {
        const p = await getPocketByName(pocket);
        pocketId = p?.id || null;
      }
      const bill = await addBill({
        name,
        amount,
        dayOfMonth: day_of_month,
        categoryId,
        pocketId,
        remindDaysBefore: remind_days_before || 3,
        autoPost: Boolean(auto_post),
      });
      const amountStr = formatRupiah(bill.amount);
      const autoStr = bill.auto_post ? ' (Auto-Post Aktif)' : '';
      return {
        status: 'executed',
        reply: `🔔 *Tagihan Berulang Disimpan*\n📌 ${bill.name}\n💰 Nominal: ${amountStr}\n📅 Jatuh tempo: Setiap tanggal ${bill.day_of_month}${autoStr}`,
        data: bill,
      };
    }

    case 'list_bills': {
      const { is_active } = action.args || {};
      const res = await listBills({ isActive: is_active });
      const reply = await respondToDataQuery({
        question: messageText || 'Daftar tagihan berulang saya',
        data: res,
      });
      return { status: 'executed', reply, data: res };
    }

    // ---- Fase 6D: Target Tabungan ----

    case 'add_goal': {
      const { name, target_amount, deadline } = action.args;
      const goal = await addGoal({ name, targetAmount: target_amount, deadline });
      return {
        status: 'executed',
        reply:
          `🎯 *Target Tabungan Dibuat*\n` +
          `📌 ${goal.name}\n` +
          `💰 Target: ${formatRupiah(goal.target_amount)}` +
          (goal.deadline ? `\n📅 Deadline: ${formatWib(goal.deadline, 'dd LLL yyyy')}` : ''),
        data: goal,
      };
    }

    case 'contribute_goal': {
      const { goal_name, goal_id, amount, pocket, note } = action.args;

      // Cari goal berdasarkan nama atau ID
      let resolvedGoalId = goal_id;
      if (!resolvedGoalId && goal_name) {
        const foundGoal = await getGoalByName(goal_name);
        if (!foundGoal) throw new Error(`Target tabungan "${goal_name}" tidak ditemukan.`);
        resolvedGoalId = foundGoal.id;
      }
      if (!resolvedGoalId) throw new Error('Nama atau ID target tabungan wajib diisi.');

      let pocketId = null;
      if (pocket) {
        const p = await getPocketByName(pocket);
        pocketId = p?.id || null;
      }

      const result = await contributeGoal({
        goalId: resolvedGoalId,
        amount,
        pocketId,
        note,
      });

      const percentStr = `${result.progress.progressPercent}%`;
      const statusStr = result.progress.progressPercent >= 100 ? ' 🎉 *TARGET TERCAPAI!*' : '';
      return {
        status: 'executed',
        reply:
          `✅ *Kontribusi Dicatat*\n` +
          `🎯 Target: ${result.goal.name}\n` +
          `💵 Disetor: ${formatRupiah(amount)}\n` +
          `📊 Progress: ${formatRupiah(result.progress.progressAmount)} / ${formatRupiah(result.goal.target_amount)} (${percentStr})${statusStr}`,
        data: result,
      };
    }

    case 'get_goal_progress': {
      const { name, goal_id, status } = action.args || {};
      let replyData;
      if (goal_id || name) {
        // Satu goal spesifik
        const goal = goal_id
          ? await (async () => {
              const { getGoalById } = await import('../services/goals.js');
              return getGoalById(goal_id);
            })()
          : await getGoalByName(name);
        if (!goal) throw new Error(`Target tabungan "${name || goal_id}" tidak ditemukan.`);
        const progress = await getGoalProgress(goal.id);
        replyData = {
          name: goal.name,
          target_amount: Number(goal.target_amount),
          progress_amount: Number(progress.progressAmount),
          progress_percent: progress.progressPercent,
          status: goal.status,
          deadline: goal.deadline,
        };
      } else {
        // Semua goals
        const goals = await listGoals({ status: status || 'active' });
        replyData = goals.map((g) => ({
          name: g.name,
          target_amount: Number(g.target_amount),
          progress_amount: Number(g.progress_amount),
          progress_percent: g.progress_percent,
          status: g.status,
          deadline: g.deadline,
        }));
      }
      const reply = await respondToDataQuery({
        question: messageText || 'Progress target tabungan saya',
        data: replyData,
      });
      return { status: 'executed', reply, data: replyData };
    }

    default:
      throw new Error(`Tool tidak dikenali: ${action.tool}`);
  }
}
