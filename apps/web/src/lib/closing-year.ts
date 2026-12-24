const FROM = '12-15'
const UNTIL = '04-15'
const LOOK_BACK_UNTIL = '01-31'

/** The year that is over, or this one from December 15. */
export function yearToClose(today: string): string {
  const year = Number(today.slice(0, 4))
  return String(today.slice(5) >= FROM ? year : year - 1)
}

/** The year to close in the months around its end, and null in the others. */
export function closingYear(today: string): string | null {
  const day = today.slice(5)
  return day >= FROM || day <= UNTIL ? yearToClose(today) : null
}

/** The year to look back on in the weeks around its end, and null in the others. */
export function pancakesYear(today: string): string | null {
  const day = today.slice(5)
  return day >= FROM || day <= LOOK_BACK_UNTIL ? yearToClose(today) : null
}
