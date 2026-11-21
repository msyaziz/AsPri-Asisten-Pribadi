/**
 * Skema Zod untuk Agentic AI (Understand & Actions).
 * Sesuai prd.md §12.3, §12.5, 02-fase2-keuangan-inti.md, 04-fase4-agenda.md.
 */

import { z } from 'zod';

export const AddTransactionActionSchema = z.object({
  tool: z.literal('add_transaction'),
  args: z.object({
    type: z.enum(['masuk', 'keluar']),
    amount: z.number().int().positive().max(1_000_000_000),
    category: z.string().nullable().optional(),
    pocket: z.string().nullable().optional(),
    note: z.string().max(200).nullable().optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  }),
});

export const SetMonthlyIncomeActionSchema = z.object({
  tool: z.literal('set_monthly_income'),
  args: z.object({
    amount: z.number().int().positive().max(1_000_000_000),
    mode: z.enum(['tambah', 'ganti']).optional().default('tambah'),
  }),
});

export const SetAllocationActionSchema = z.object({
  tool: z.literal('set_allocation'),
  args: z.object({
    items: z
      .array(
        z.object({
          pocket: z.string().min(1),
          percent: z.number().min(0).max(100).optional(),
          amount: z.number().int().nonnegative().optional(),
        })
      )
      .min(1),
  }),
});

export const CreatePocketActionSchema = z.object({
  tool: z.literal('create_pocket'),
  args: z.object({
    name: z.string().min(1).max(50),
    rollover_mode: z.enum(['carry', 'return']).optional().default('carry'),
  }),
});

export const RenamePocketActionSchema = z.object({
  tool: z.literal('rename_pocket'),
  args: z.object({
    old_name: z.string().min(1),
    new_name: z.string().min(1).max(50),
  }),
});

export const SetPocketActiveActionSchema = z.object({
  tool: z.literal('set_pocket_active'),
  args: z.object({
    name: z.string().min(1),
    is_active: z.boolean(),
  }),
});

export const SetRolloverModeActionSchema = z.object({
  tool: z.literal('set_rollover_mode'),
  args: z.object({
    pocket: z.string().min(1),
    mode: z.enum(['carry', 'return']),
  }),
});

export const TransferBetweenPocketsActionSchema = z.object({
  tool: z.literal('transfer_between_pockets'),
  args: z.object({
    from: z.string().nullable().optional(),
    to: z.string().nullable().optional(),
    amount: z.number().int().positive().max(1_000_000_000),
    note: z.string().max(200).nullable().optional(),
  }),
});

// Tool Baca untuk Tanya Data (Fase 3 & prd.md §12.4)
export const GetTotalMoneyActionSchema = z.object({
  tool: z.literal('get_total_money'),
  args: z.object({}).optional().default({}),
});

export const GetPocketBalanceActionSchema = z.object({
  tool: z.literal('get_pocket_balance'),
  args: z
    .object({
      pocket: z.string().nullable().optional(),
    })
    .optional()
    .default({}),
});

export const GetMainBalanceActionSchema = z.object({
  tool: z.literal('get_main_balance'),
  args: z.object({}).optional().default({}),
});

export const GetSpendingActionSchema = z.object({
  tool: z.literal('get_spending'),
  args: z
    .object({
      range: z.string().nullable().optional(),
      date_from: z.string().nullable().optional(),
      date_to: z.string().nullable().optional(),
      category: z.string().nullable().optional(),
      pocket: z.string().nullable().optional(),
    })
    .optional()
    .default({}),
});

export const GetIncomeActionSchema = z.object({
  tool: z.literal('get_income'),
  args: z
    .object({
      range: z.string().nullable().optional(),
      date_from: z.string().nullable().optional(),
      date_to: z.string().nullable().optional(),
    })
    .optional()
    .default({}),
});

export const ListTransactionsActionSchema = z.object({
  tool: z.literal('list_transactions'),
  args: z
    .object({
      range: z.string().nullable().optional(),
      date_from: z.string().nullable().optional(),
      date_to: z.string().nullable().optional(),
      limit: z.number().int().positive().max(50).optional().default(10),
      type: z.enum(['masuk', 'keluar']).optional(),
      pocket: z.string().nullable().optional(),
      category: z.string().nullable().optional(),
    })
    .optional()
    .default({}),
});

export const GetMonthlyReportActionSchema = z.object({
  tool: z.literal('get_monthly_report'),
  args: z
    .object({
      year: z.number().int().optional(),
      month: z.number().int().min(1).max(12).optional(),
    })
    .optional()
    .default({}),
});

// ---- Fase 4: Agenda Action Schemas ----

export const AddEventActionSchema = z.object({
  tool: z.literal('add_event'),
  args: z.object({
    kind: z.enum(['event', 'task']).default('event'),
    title: z.string().min(1).max(200),
    starts_at: z.string().min(1), // ISO datetime string
    ends_at: z.string().optional(),
    recurrence: z.string().optional(), // 'daily' | 'weekly:MON' | 'monthly:15'
    remind_offsets: z.array(z.number().int().nonnegative()).optional(),
  }),
});

export const CompleteTaskActionSchema = z.object({
  tool: z.literal('complete_task'),
  args: z.object({
    event_id: z.number().int().positive().optional(),
    title: z.string().optional(), // fallback: cari berdasarkan judul
  }),
});

export const AddNoteActionSchema = z.object({
  tool: z.literal('add_note'),
  args: z.object({
    content: z.string().min(1).max(2000),
    tags: z.array(z.string()).optional(),
    note_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }),
});

export const ListEventsActionSchema = z.object({
  tool: z.literal('list_events'),
  args: z
    .object({
      kind: z.enum(['event', 'task']).optional(),
      status: z.enum(['open', 'completed']).optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .optional()
    .default({}),
});

export const SearchNotesActionSchema = z.object({
  tool: z.literal('search_notes'),
  args: z.object({
    keyword: z.string().min(1),
  }),
});

// ---- Fase 6: Hutang & Piutang Schemas ----

export const AddDebtActionSchema = z.object({
  tool: z.literal('add_debt'),
  args: z.object({
    person: z.string().min(1).max(100),
    direction: z.enum(['hutang', 'piutang']),
    amount: z.number().int().positive().max(1_000_000_000),
    due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    note: z.string().max(200).nullable().optional(),
    affect_balance: z.boolean().optional().default(false),
    pocket: z.string().nullable().optional(),
  }),
});

export const PayDebtActionSchema = z.object({
  tool: z.literal('pay_debt'),
  args: z.object({
    id: z.number().int().positive().optional(),
    person: z.string().optional(),
    amount: z.number().int().positive().max(1_000_000_000),
    affect_balance: z.boolean().optional().default(false),
    pocket: z.string().nullable().optional(),
  }),
});

export const GetDebtsActionSchema = z.object({
  tool: z.literal('get_debts'),
  args: z
    .object({
      direction: z.enum(['hutang', 'piutang']).optional(),
      status: z.enum(['open', 'paid', 'all']).optional(),
      person: z.string().optional(),
    })
    .optional()
    .default({}),
});

// ---- Fase 6D: Target Tabungan (Savings Goals) Schemas ----

export const AddGoalActionSchema = z.object({
  tool: z.literal('add_goal'),
  args: z.object({
    name: z.string().min(1).max(100),
    target_amount: z.number().int().positive().max(1_000_000_000),
    deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  }),
});

export const ContributeGoalActionSchema = z.object({
  tool: z.literal('contribute_goal'),
  args: z.object({
    goal_name: z.string().optional(),
    goal_id: z.number().int().positive().optional(),
    amount: z.number().int().positive().max(1_000_000_000),
    pocket: z.string().nullable().optional(),
    note: z.string().max(200).nullable().optional(),
  }),
});

export const GetGoalProgressActionSchema = z.object({
  tool: z.literal('get_goal_progress'),
  args: z
    .object({
      name: z.string().optional(),
      goal_id: z.number().int().positive().optional(),
      status: z.enum(['active', 'done', 'cancelled', 'all']).optional(),
    })
    .optional()
    .default({}),
});

// ---- Fase 6C: Tagihan Berulang (Recurring Bills) Schemas ----

export const AddRecurringBillActionSchema = z.object({
  tool: z.literal('add_recurring_bill'),
  args: z.object({
    name: z.string().min(1).max(100),
    amount: z.number().int().positive().max(1_000_000_000),
    day_of_month: z.number().int().min(1).max(31),
    category: z.string().nullable().optional(),
    pocket: z.string().nullable().optional(),
    remind_days_before: z.number().int().min(0).max(30).optional().default(3),
    auto_post: z.boolean().optional().default(false),
  }),
});

export const ListBillsActionSchema = z.object({
  tool: z.literal('list_bills'),
  args: z
    .object({
      is_active: z.boolean().optional(),
    })
    .optional()
    .default({}),
});

export const ActionSchema = z.discriminatedUnion('tool', [
  AddTransactionActionSchema,
  SetMonthlyIncomeActionSchema,
  SetAllocationActionSchema,
  CreatePocketActionSchema,
  RenamePocketActionSchema,
  SetPocketActiveActionSchema,
  SetRolloverModeActionSchema,
  TransferBetweenPocketsActionSchema,
  GetTotalMoneyActionSchema,
  GetPocketBalanceActionSchema,
  GetMainBalanceActionSchema,
  GetSpendingActionSchema,
  GetIncomeActionSchema,
  ListTransactionsActionSchema,
  GetMonthlyReportActionSchema,
  // Fase 4
  AddEventActionSchema,
  CompleteTaskActionSchema,
  AddNoteActionSchema,
  ListEventsActionSchema,
  SearchNotesActionSchema,
  // Fase 6
  AddDebtActionSchema,
  PayDebtActionSchema,
  GetDebtsActionSchema,
  AddRecurringBillActionSchema,
  ListBillsActionSchema,
  // Fase 6D
  AddGoalActionSchema,
  ContributeGoalActionSchema,
  GetGoalProgressActionSchema,
]);

export const INTENTS = [
  'catat_transaksi',
  'uang_bulanan',
  'atur_kantong',
  'transfer_kantong',
  'tanya_data',
  'chat_biasa',
  'klarifikasi',
  // Fase 4
  'tambah_jadwal',
  'selesai_tugas',
  'catat_note',
  // Fase 6
  'hutang_piutang',
  'tagihan_berulang',
  'target_tabungan',
];

export const UnderstandSchema = z.object({
  intent: z.enum(INTENTS),
  confidence: z.number().min(0).max(1),
  actions: z.array(ActionSchema).max(5),
  clarification: z.string().nullable(),
});
