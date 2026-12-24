// Display source for the cheatsheet. Kept alongside the intent-mapper so the
// advertised keys stay in step with what resolveIntent actually handles.

export interface KeyBinding {
  keys: string
  description: string
}

export const KEYBOARD_BINDINGS: KeyBinding[] = [
  { keys: 'j / k', description: 'Move cursor down / up' },
  { keys: 'g g', description: 'Jump to first item' },
  { keys: 'G', description: 'Jump to last item' },
  { keys: 'Enter / o', description: 'Open or edit the cursored item' },
  { keys: 'd', description: 'Delete the cursored expense' },
  { keys: 'y y', description: 'Duplicate the cursored expense' },
  { keys: 'u', description: 'Undo the last delete' },
  { keys: 'g d', description: 'Go to Dashboard' },
  { keys: 'g p', description: 'Go to Personal' },
  { keys: 'g b', description: 'Go to Business' },
  { keys: 'g s', description: 'Go to Settings' },
  { keys: 'a', description: 'Add an expense (Quick Add)' },
  { keys: ':', description: 'Quick capture — type an expense' },
  { keys: 'f', description: 'Hint mode — jump to a visible target' },
  { keys: '[ / ]', description: 'Previous / next month' },
  { keys: '/', description: 'Search expenses and pages' },
  { keys: '⌘K / Ctrl-K', description: 'Search, also while typing in a field' },
  { keys: '?', description: 'Show this cheatsheet' },
  { keys: 'Esc', description: 'Clear cursor / close' },
]
