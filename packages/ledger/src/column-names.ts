const COLUMN_NAME = /^[a-z][a-z0-9_]*$/

// The message leaves the name out, because a payload can hold what someone wrote.
export function columnNames(row: Record<string, unknown>): string[] {
  const names = Object.keys(row)
  if (!names.every((name) => COLUMN_NAME.test(name))) {
    throw new Error('An entry has an unexpected column name')
  }
  return names
}
