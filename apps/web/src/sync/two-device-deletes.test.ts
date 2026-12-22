import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createTestDatabase } from '../db/test-db.js'
import { runMigrations } from '../db/migrations.js'
import { seedDefaultData } from '../db/seed.js'
import {
  createPanel,
  createCategory,
  logSyncEntry,
  softDeleteExpense,
  updateExpense,
  type ExpenseRow,
} from '../db/queries.js'
import { deleteGroup } from '../db/group-deletes.js'
import { getExpenseReceipts, createReceipt } from '../db/receipts.js'
import { saveNewExpense } from '../db/save-expense.js'
import type { Database } from '../db/interface.js'
import { createBackup, restoreBackup } from '../db/backup.js'
import { reconcileAfterAuth } from './reconcile.js'
import { createSyncEngine } from './sync-engine.js'
import { installFakeSyncServer, type FakeSyncServer } from './test-sync-server.js'
import { storeToken } from './api-client.js'

const USER = { id: 'server-user-id', email: 'real@email.com', baseCurrency: 'USD' }

interface Device {
  db: Database
  storage: Record<string, string>
}

type Column = 'category_id' | 'panel_id'

let server: FakeSyncServer

function nextMoment(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5))
}

// Each device keeps its own sync cursor, so its stored values are swapped in around its work.
async function on<T>(device: Device, work: () => Promise<T>): Promise<T> {
  localStorage.clear()
  for (const [key, value] of Object.entries(device.storage)) localStorage.setItem(key, value)
  const result = await work()
  device.storage = Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((key) => [
      key,
      localStorage.getItem(key)!,
    ]),
  )
  return result
}

async function sync(device: Device): Promise<void> {
  await on(device, async () => {
    const engine = createSyncEngine(device.db)
    await engine.sync(true)
    engine.stop()
  })
}

async function localDevice(): Promise<Device> {
  const device: Device = { db: createTestDatabase(), storage: {} }
  await runMigrations(device.db)
  await seedDefaultData(device.db, 'local@pancakemaker.app', 'USD')
  return device
}

async function signIn(device: Device): Promise<void> {
  await on(device, async () => {
    storeToken('test-token')
    await reconcileAfterAuth(device.db, USER)
  })
  await sync(device)
}

async function signedInDevice(): Promise<Device> {
  const device = await localDevice()
  await signIn(device)
  return device
}

interface Setup {
  laptop: Device
  routeId: string
  panel: string
  category: string
  otherPanel: string
  otherCategory: string
}

async function setUp(device?: Device): Promise<Setup> {
  const laptop = device ?? (await signedInDevice())
  const [{ id: routeId }] = await laptop.db.query<{ id: string }>(
    "SELECT id FROM routes WHERE type = 'personal'",
  )
  const add = async (table: string, row: { id: string }): Promise<string> => {
    await logSyncEntry(laptop.db, await userId(laptop), table, row.id, 'create', { ...row })
    return row.id
  }
  const { db } = laptop
  return {
    laptop,
    routeId,
    panel: await add('panels', await createPanel(db, routeId, 'Trip', 'USD', 50)),
    otherPanel: await add('panels', await createPanel(db, routeId, 'Home', 'USD', 51)),
    category: await add('categories', await createCategory(db, routeId, 'Coffee', '#fff', 50)),
    otherCategory: await add('categories', await createCategory(db, routeId, 'Food', '#fff', 51)),
  }
}

async function spend(
  device: Device,
  ids: Pick<Setup, 'panel' | 'category'>,
  description: string,
  extra: Partial<Parameters<typeof saveNewExpense>[2]> = {},
): Promise<string> {
  const { id } = await saveNewExpense(device.db, await userId(device), {
    panelId: ids.panel,
    categoryId: ids.category,
    amount: 500,
    currency: 'USD',
    date: '2026-01-05',
    description,
    ...extra,
  })
  return id
}

async function userId(device: Device): Promise<string> {
  const [user] = await device.db.query<{ id: string }>('SELECT id FROM users')
  return user.id
}

async function remove(
  device: Device,
  column: Column,
  id: string,
  target: string | null,
): Promise<void> {
  const table = column === 'category_id' ? 'categories' : 'panels'
  await deleteGroup(device.db, await userId(device), table, id, target)
}

// What versions before this fix did: no entry for each expense, and no word on what
// happened to a panel's expenses.
async function removeOnOldVersion(
  device: Device,
  column: Column,
  id: string,
  target: string | null,
): Promise<void> {
  const table = column === 'category_id' ? 'categories' : 'panels'
  if (target) {
    await device.db.execute(`UPDATE expenses SET ${column} = ? WHERE ${column} = ?`, [target, id])
  } else {
    await device.db.execute(`DELETE FROM expenses WHERE ${column} = ?`, [id])
  }
  await device.db.execute(`DELETE FROM ${table} WHERE id = ?`, [id])
  const moved = target && column === 'category_id' ? { reassignToCategoryId: target } : {}
  await logSyncEntry(device.db, await userId(device), table, id, 'delete', { id, ...moved })
}

async function change(
  device: Device,
  id: string,
  updates: Parameters<typeof updateExpense>[2],
): Promise<void> {
  const row = await updateExpense(device.db, id, updates)
  await logSyncEntry(device.db, await userId(device), 'expenses', id, 'update', { ...row })
}

async function removeExpense(device: Device, id: string): Promise<void> {
  await softDeleteExpense(device.db, id)
  await logSyncEntry(device.db, await userId(device), 'expenses', id, 'delete', { id })
}

async function state(device: Device): Promise<unknown> {
  return {
    expenses: await device.db.query(
      `SELECT id, description, amount, panel_id, category_id FROM expenses
       WHERE deleted_at IS NULL ORDER BY id`,
    ),
    categories: await device.db.query('SELECT id, name FROM categories ORDER BY id'),
    panels: await device.db.query('SELECT id, name FROM panels ORDER BY id'),
  }
}

// Syncs until everything has arrived, then checks that every device, and one that signs in
// only now, ended up the same.
async function settle(...devices: Device[]): Promise<Record<string, string>> {
  for (let round = 0; round < 3; round++) {
    for (const device of devices) {
      await sync(device)
      await nextMoment()
    }
  }
  const entries = server.entries.length
  for (const device of devices) await sync(device)
  expect(server.entries).toHaveLength(entries)
  const all = [...devices, await signedInDevice()]
  for (const device of all) expect(await state(device)).toEqual(await state(all[0]))
  return expenses(all[0])
}

async function expenses(device: Device): Promise<Record<string, string>> {
  const rows = await device.db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY description',
  )
  return Object.fromEntries(
    rows.map((row) => [row.description ?? '', `${row.panel_id} ${row.category_id}`]),
  )
}

async function exists(device: Device, table: string, id: string): Promise<boolean> {
  return (await device.db.query(`SELECT id FROM ${table} WHERE id = ?`, [id])).length > 0
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  server = installFakeSyncServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe.each([
  { name: 'category', table: 'categories', column: 'category_id' as const },
  { name: 'panel', table: 'panels', column: 'panel_id' as const },
])('deleting a $name with expenses', ({ table, column }) => {
  const removed = (setup: Setup): string => (column === 'panel_id' ? setup.panel : setup.category)
  const target = (setup: Setup): string =>
    column === 'panel_id' ? setup.otherPanel : setup.otherCategory

  it('removes it and its expenses from the other device', async () => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await remove(setup.laptop, column, removed(setup), null)
    await sync(setup.laptop)
    await sync(phone)

    // #then
    expect(await expenses(phone)).toEqual({})
    expect(await exists(phone, table, removed(setup))).toBe(false)
  })

  it('moves its expenses on the other device', async () => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await remove(setup.laptop, column, removed(setup), target(setup))
    await sync(setup.laptop)
    await sync(phone)

    // #then
    expect(await expenses(phone)).toEqual(await expenses(setup.laptop))
    expect(await exists(phone, table, removed(setup))).toBe(false)
  })

  it('gives a new device the expenses that were moved', async () => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    await remove(setup.laptop, column, removed(setup), target(setup))
    await sync(setup.laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(Object.keys(await expenses(phone))).toEqual(['latte'])
    expect(await expenses(phone)).toEqual(await expenses(setup.laptop))
  })

  it('keeps an expense that was moved out by hand just before', async () => {
    // #given
    const setup = await setUp()
    const latte = await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await updateExpense(
      setup.laptop.db,
      latte,
      column === 'panel_id' ? { panelId: target(setup) } : { categoryId: target(setup) },
    )
    await logSyncEntry(setup.laptop.db, USER.id, 'expenses', latte, 'update', {
      id: latte,
      [column]: target(setup),
    })
    await remove(setup.laptop, column, removed(setup), null)
    await sync(setup.laptop)
    await sync(phone)

    // #then
    expect(Object.keys(await expenses(phone))).toEqual(['latte'])
    expect(await expenses(phone)).toEqual(await expenses(setup.laptop))
  })

  it.each([
    { how: 'with its expenses', moves: false },
    { how: 'after moving its expenses', moves: true },
  ])('keeps an expense added offline on the other device when deleted $how', async ({ moves }) => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await remove(setup.laptop, column, removed(setup), moves ? target(setup) : null)
    await sync(setup.laptop)
    await nextMoment()
    await spend(phone, setup, 'offline mocha')
    await sync(phone)
    await sync(phone)
    await sync(setup.laptop)
    const tablet = await signedInDevice()

    // #then
    const onPhone = await expenses(phone)
    expect(Object.keys(onPhone)).toEqual(moves ? ['latte', 'offline mocha'] : ['offline mocha'])
    expect(await expenses(setup.laptop)).toEqual(onPhone)
    expect(await expenses(tablet)).toEqual(onPhone)
  })
})

describe('a panel delete from an older version, which never said what happened to the expenses', () => {
  it('keeps the expenses in the default panel', async () => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()
    const [{ id: defaultPanel }] = await phone.db.query<{ id: string }>(
      'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
      [setup.routeId],
    )

    // #when
    await removeOnOldVersion(setup.laptop, 'panel_id', setup.panel, defaultPanel)
    await sync(setup.laptop)
    await sync(phone)

    // #then
    expect(await expenses(phone)).toEqual({ latte: `${defaultPanel} ${setup.category}` })
    expect(await exists(phone, 'panels', setup.panel)).toBe(false)
  })
})

describe('deleting a category with a recurring series', () => {
  async function addSeries(setup: Setup): Promise<string> {
    const { id } = await saveNewExpense(setup.laptop.db, USER.id, {
      panelId: setup.panel,
      categoryId: setup.category,
      amount: 900,
      currency: 'USD',
      date: '2026-01-05',
      description: 'series',
      isRecurring: true,
      recurrenceType: 'monthly',
      recurrenceDay: 5,
    })
    return id
  }

  async function addCopy(device: Device, setup: Setup, seriesId: string): Promise<void> {
    await device.db.execute(
      `INSERT INTO expenses (id, panel_id, category_id, amount, currency, date, description, source_expense_id, created_at, updated_at)
       VALUES ('copy', ?, ?, 900, 'USD', '2026-02-05', 'copy', ?, '2026-02-05', '2026-02-05')`,
      [setup.panel, setup.category, seriesId],
    )
  }

  it('removes the occurrences the other device generated itself', async () => {
    // #given
    const setup = await setUp()
    const seriesId = await addSeries(setup)
    await sync(setup.laptop)
    const phone = await signedInDevice()
    await addCopy(phone, setup, seriesId)

    // #when
    await remove(setup.laptop, 'category_id', setup.category, null)
    await sync(setup.laptop)
    await sync(phone)

    // #then
    expect(await expenses(phone)).toEqual({})
  })

  it('deletes an occurrence changed offline along with its series', async () => {
    // #given
    const setup = await setUp()
    const seriesId = await addSeries(setup)
    await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()
    await addCopy(phone, setup, seriesId)

    // #when
    await remove(setup.laptop, 'category_id', setup.category, null)
    await sync(setup.laptop)
    await nextMoment()
    const [copy] = await phone.db.query<ExpenseRow>("SELECT * FROM expenses WHERE id = 'copy'")
    await logSyncEntry(phone.db, USER.id, 'expenses', 'copy', 'create', { ...copy })

    // #then
    expect(await settle(phone, setup.laptop)).toEqual({})
  })
})

describe('deletes and restores in one batch', () => {
  it('keeps a category restored from a backup after its delete', async () => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()
    const [category] = await setup.laptop.db.query<Record<string, unknown>>(
      'SELECT * FROM categories WHERE id = ?',
      [setup.category],
    )

    // #when
    await remove(setup.laptop, 'category_id', setup.category, null)
    await setup.laptop.db.execute(
      `INSERT INTO categories (${Object.keys(category).join(', ')}) VALUES (${Object.keys(category)
        .map(() => '?')
        .join(', ')})`,
      Object.values(category),
    )
    await logSyncEntry(setup.laptop.db, USER.id, 'categories', setup.category, 'create', category)
    await spend(setup.laptop, setup, 'restored')
    await sync(setup.laptop)
    await sync(phone)

    // #then
    expect(Object.keys(await expenses(phone))).toEqual(['restored'])
    expect(await expenses(setup.laptop)).toEqual(await expenses(phone))
  })
})

describe('deletes before the first sign-in', () => {
  it('gives a new device the expenses moved out of a starter category', async () => {
    // #given
    const laptop = await localDevice()
    const [{ id: localUser }] = await laptop.db.query<{ id: string }>('SELECT id FROM users')
    const [panel] = await laptop.db.query<{ id: string; route_id: string }>(
      'SELECT id, route_id FROM panels WHERE is_default = 1',
    )
    const [from, to] = await laptop.db.query<{ id: string }>(
      'SELECT id FROM categories WHERE route_id = ?',
      [panel.route_id],
    )
    await saveNewExpense(laptop.db, localUser, {
      panelId: panel.id,
      categoryId: from.id,
      amount: 500,
      currency: 'USD',
      date: '2026-01-05',
      description: 'latte',
    })
    await remove(laptop, 'category_id', from.id, to.id)
    await signIn(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await expenses(phone)).toEqual({ latte: `${panel.id} ${to.id}` })
  })
})

describe('changes made on two devices around a delete', () => {
  it.each(['category_id', 'panel_id'] as const)(
    'keeps an expense that was synced before the delete but not seen by it (%s)',
    async (column) => {
      // #given
      const setup = await setUp()
      await sync(setup.laptop)
      const phone = await signedInDevice()
      await spend(phone, setup, 'mocha')
      await sync(phone)

      // #when
      await remove(setup.laptop, column, column === 'panel_id' ? setup.panel : setup.category, null)

      // #then
      expect(Object.keys(await settle(setup.laptop, phone))).toEqual(['mocha'])
    },
  )

  it('moves an unseen expense with the others', async () => {
    // #given
    const setup = await setUp()
    await sync(setup.laptop)
    const phone = await signedInDevice()
    await spend(phone, setup, 'mocha')
    await sync(phone)

    // #when
    await remove(setup.laptop, 'category_id', setup.category, setup.otherCategory)

    // #then
    expect(await settle(setup.laptop, phone)).toEqual({
      mocha: `${setup.panel} ${setup.otherCategory}`,
    })
  })

  it.each(['edited', 'deleted'])('keeps a later change to a moved series: %s', async (kind) => {
    // #given
    const setup = await setUp()
    const series = await spend(setup.laptop, setup, 'series')
    await spend(setup.laptop, { ...setup, category: setup.otherCategory }, 'occurrence', {
      sourceExpenseId: series,
      date: '2026-02-05',
    })
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await remove(setup.laptop, 'category_id', setup.category, setup.otherCategory)
    if (kind === 'edited') await change(setup.laptop, series, { amount: 1200 })
    else await removeExpense(setup.laptop, series)
    await settle(setup.laptop, phone)

    // #then
    const [row] = await phone.db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [series])
    expect(kind === 'edited' ? row.amount : row.deleted_at !== null).toBe(
      kind === 'edited' ? 1200 : true,
    )
  })

  it.each([
    { first: 'laptop', phoneTarget: false },
    { first: 'laptop', phoneTarget: true },
    { first: 'phone', phoneTarget: false },
    { first: 'phone', phoneTarget: true },
  ])(
    'keeps expenses moved into a category deleted elsewhere: $first first, moved on: $phoneTarget',
    async ({ first, phoneTarget }) => {
      // #given
      const setup = await setUp()
      const third = await createCategory(setup.laptop.db, setup.routeId, 'Third', '#fff', 52)
      await logSyncEntry(setup.laptop.db, USER.id, 'categories', third.id, 'create', { ...third })
      await spend(setup.laptop, setup, 'latte')
      await sync(setup.laptop)
      const phone = await signedInDevice()
      const tablet = await signedInDevice()

      // #when
      await remove(setup.laptop, 'category_id', setup.category, setup.otherCategory)
      await remove(phone, 'category_id', setup.otherCategory, phoneTarget ? third.id : null)
      const order = first === 'laptop' ? [setup.laptop, phone] : [phone, setup.laptop]

      // #then
      expect(Object.keys(await settle(...order, tablet))).toEqual(['latte'])
    },
  )

  it.each([true, false])(
    'agrees when both devices delete the same category (laptop moves: %s)',
    async (laptopMoves) => {
      // #given
      const setup = await setUp()
      await spend(setup.laptop, setup, 'latte')
      await sync(setup.laptop)
      const phone = await signedInDevice()

      // #when
      await remove(
        setup.laptop,
        'category_id',
        setup.category,
        laptopMoves ? setup.otherCategory : null,
      )
      const [fallback] = await phone.db.query<{ id: string }>(
        'SELECT id FROM categories WHERE route_id = ? ORDER BY sort_order LIMIT 1',
        [setup.routeId],
      )
      await remove(phone, 'category_id', setup.category, fallback.id)

      // #then
      expect(await settle(setup.laptop, phone)).toEqual(
        laptopMoves ? { latte: `${setup.panel} ${fallback.id}` } : {},
      )
    },
  )

  it.each(['before', 'after'])(
    'agrees when the other device recategorized an expense %s the delete arrived',
    async (when) => {
      // #given
      const setup = await setUp()
      const latte = await spend(setup.laptop, setup, 'latte')
      await sync(setup.laptop)
      const phone = await signedInDevice()

      // #when
      await change(phone, latte, { categoryId: setup.otherCategory })
      if (when === 'before') await sync(phone)
      await remove(setup.laptop, 'category_id', setup.category, null)
      await sync(setup.laptop)

      // #then
      expect(await settle(phone, setup.laptop)).toEqual({})
    },
  )

  it('agrees when two devices both add to a deleted category', async () => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()
    const tablet = await signedInDevice()

    // #when
    await remove(setup.laptop, 'category_id', setup.category, null)
    await sync(setup.laptop)
    await spend(phone, setup, 'mocha')
    await spend(tablet, setup, 'tea')

    // #then
    expect(Object.keys(await settle(phone, tablet, setup.laptop))).toEqual(['mocha', 'tea'])
  })

  it('does not bring back a category when an expense deleted with it was edited elsewhere', async () => {
    // #given
    const setup = await setUp()
    const latte = await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await remove(setup.laptop, 'category_id', setup.category, null)
    await sync(setup.laptop)
    await change(phone, latte, { amount: 700 })
    await settle(phone, setup.laptop)

    // #then
    expect(await exists(phone, 'categories', setup.category)).toBe(false)
  })

  it('agrees when every entry arrives on its own page', async () => {
    // #given
    vi.mocked(fetch).mockRestore()
    server = installFakeSyncServer({ pageSize: 1 })
    const setup = await setUp()
    await sync(setup.laptop)
    const phone = await signedInDevice()
    await spend(phone, setup, 'mocha')
    await sync(phone)

    // #when
    await remove(setup.laptop, 'category_id', setup.category, setup.otherCategory)

    // #then
    expect(Object.keys(await settle(setup.laptop, phone))).toEqual(['mocha'])
  })

  it('keeps the receipt of an expense the delete did not know about', async () => {
    // #given
    const setup = await setUp()
    await sync(setup.laptop)
    const phone = await signedInDevice()
    const mocha = await spend(phone, setup, 'mocha')
    await createReceipt(phone.db, USER.id, {
      id: '11111111-1111-4111-8111-111111111111',
      expenseKey: mocha,
      contentType: 'image/jpeg',
      byteSize: 100,
    })
    await sync(phone)

    // #when
    await remove(setup.laptop, 'category_id', setup.category, null)
    await settle(setup.laptop, phone)

    // #then
    expect(await getExpenseReceipts(setup.laptop.db, mocha)).toHaveLength(1)
  })
})

describe('expenses nobody chose to delete', () => {
  it('keeps the occurrences of a series whose first charge was deleted by itself', async () => {
    // #given
    const setup = await setUp()
    const series = await spend(setup.laptop, setup, 'series')
    await spend(setup.laptop, setup, 'occurrence', {
      sourceExpenseId: series,
      date: '2026-02-05',
    })
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await remove(setup.laptop, 'category_id', setup.otherCategory, null)
    await remove(phone, 'category_id', setup.category, setup.otherCategory)
    await removeExpense(phone, series)

    // #then
    expect(Object.keys(await settle(setup.laptop, phone))).toEqual(['occurrence'])
  })

  it('agrees when a delete is undone after its category was deleted elsewhere', async () => {
    // #given
    const setup = await setUp()
    const latte = await spend(setup.laptop, setup, 'latte')
    await sync(setup.laptop)
    const phone = await signedInDevice()
    await removeExpense(setup.laptop, latte)
    await sync(setup.laptop)
    await sync(phone)

    // #when
    await remove(phone, 'category_id', setup.category, null)
    await sync(phone)
    await setup.laptop.db.execute('UPDATE expenses SET deleted_at = NULL WHERE id = ?', [latte])
    await logSyncEntry(setup.laptop.db, USER.id, 'expenses', latte, 'update', {
      id: latte,
      deleted_at: null,
    })

    // #then
    expect(await settle(setup.laptop, phone)).toEqual({})
  })

  it('keeps an expense added after an older version deleted its category offline', async () => {
    // #given
    const setup = await setUp()
    await sync(setup.laptop)
    const phone = await signedInDevice()
    await removeOnOldVersion(setup.laptop, 'category_id', setup.category, null)
    await nextMoment()

    // #when
    await spend(phone, setup, 'mocha')
    await sync(phone)
    await sync(setup.laptop)
    await sync(phone)

    // #then
    expect(Object.keys(await expenses(phone))).toEqual(['mocha'])
    expect(Object.keys(await expenses(await signedInDevice()))).toEqual(['mocha'])
  })

  it('returns expenses restored from a backup before signing in', async () => {
    // #given
    const setup = await setUp()
    await spend(setup.laptop, setup, 'latte')
    const backup = await createBackup(setup.laptop.db)
    await remove(setup.laptop, 'category_id', setup.category, null)
    await sync(setup.laptop)

    // #when
    const phone = await localDevice()
    await restoreBackup(phone.db, await userId(phone), backup)
    await signIn(phone)

    // #then
    expect(Object.keys(await settle(phone, setup.laptop))).toEqual(['latte'])
  })

  it('does not bring back a panel’s deleted expenses when another was moved out by hand', async () => {
    // #given
    const setup = await setUp(await localDevice())
    const latte = await spend(setup.laptop, setup, 'latte')
    await spend(setup.laptop, setup, 'scone')
    await change(setup.laptop, latte, { panelId: setup.otherPanel })
    await removeOnOldVersion(setup.laptop, 'panel_id', setup.panel, null)

    // #when
    await signIn(setup.laptop)

    // #then
    expect(Object.keys(await settle(setup.laptop))).toEqual(['latte'])
  })
})

describe('a category with a series that continues in another category', () => {
  it('can be deleted, leaving the other occurrence in place', async () => {
    // #given
    const setup = await setUp()
    const series = await spend(setup.laptop, setup, 'series')
    await spend(setup.laptop, { ...setup, category: setup.otherCategory }, 'occurrence', {
      sourceExpenseId: series,
      date: '2026-02-05',
    })
    await sync(setup.laptop)
    const phone = await signedInDevice()

    // #when
    await remove(setup.laptop, 'category_id', setup.category, null)

    // #then
    expect(Object.keys(await settle(setup.laptop, phone))).toEqual(['occurrence'])
    expect(await exists(phone, 'categories', setup.category)).toBe(false)
  })
})

describe('the first sign-in of a device that was used without an account', () => {
  it.each([0, 600])('leaves it as it was, with %i expenses logged after a move', async (later) => {
    // #given
    const setup = await setUp(await localDevice())
    const latte = await spend(setup.laptop, setup, 'latte')
    const scone = await spend(setup.laptop, setup, 'scone')
    await remove(setup.laptop, 'category_id', setup.category, setup.otherCategory)
    for (let i = 0; i < later; i++) {
      await spend(setup.laptop, { ...setup, category: setup.otherCategory }, `later ${i}`)
    }
    await removeExpense(setup.laptop, latte)
    await change(setup.laptop, scone, { amount: 1200 })
    const before = await state(setup.laptop)

    // #when
    await signIn(setup.laptop)
    await settle(setup.laptop)

    // #then
    expect(await state(setup.laptop)).toEqual(before)
  })

  it.each([
    { column: 'panel_id' as const, moved: false },
    { column: 'panel_id' as const, moved: true },
    { column: 'category_id' as const, moved: false },
    { column: 'category_id' as const, moved: true },
  ])(
    'replays an older version’s delete as it happened ($column, moved: $moved)',
    async ({ column, moved }) => {
      // #given
      const setup = await setUp(await localDevice())
      const [{ id: defaultPanel }] = await setup.laptop.db.query<{ id: string }>(
        'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
        [setup.routeId],
      )
      await spend(setup.laptop, setup, 'latte')
      const target = column === 'panel_id' ? defaultPanel : setup.otherCategory
      await removeOnOldVersion(
        setup.laptop,
        column,
        column === 'panel_id' ? setup.panel : setup.category,
        moved ? target : null,
      )
      const before = await state(setup.laptop)

      // #when
      await signIn(setup.laptop)
      await settle(setup.laptop)

      // #then
      expect(await state(setup.laptop)).toEqual(before)
    },
  )
})
