# Year comparison

Planned as 1.18.0. It extends the Yearly review.

## Problem

The Yearly review compares a year with the one before it in a single percentage. "+18%" says that something changed, but not what or why. It can also mislead: when one of the years was only partly logged, the other one looks like a spending spree.

The app knows more than it says. It has every expense of both years, each recurring charge with its old and new price, and the charges that are already coming next year.

## Goals

- Show what changed between any two years, in money first, and why.
- Never compare a year that was hardly logged as if it were complete.
- Show which recurring charges cost more than before, and what that adds up to.
- Show what the next year already costs before anything new is bought.
- Work offline, on the device, with nothing new on the server.

## Not in this part

- **Close the year,** a checklist before taxes. It is the next part.
- **Year in Pancakes,** cards to swipe through and share. It comes after that.
- **A tool for a connected AI.** It can already get the totals of any dates.
- **Budgets.**
- **Merging names in the app.** A connected AI can rename expenses, with an undo.

## Choosing the years

The page stays at `/year/2026`. A new picker, **Compared with**, lists every earlier year that has expenses in the chosen scope, newest first. It starts on the first of them, usually the year before, and it only shows when there are two or more. A later year isn't offered, because that is the same comparison on the page of that year. The choice is in the address as `vs=2024`, so Back and shared links work.

On the page of the running year, both count up to the same date, as today.

## Partly logged years

Personal and Business are checked one by one. A route is compared only if neither year has expenses in fewer than half as many months as the other. With 1 month against 12 it is left out. With 3 against 4 it is compared, because the person simply doesn't spend often there.

A route that is left out is named: "Personal isn't compared, because 2025 has expenses in only 1 month." On the page of the running year, the note adds up to which date it counted. If the first expense of a compared route falls later in the earlier year than January, a note says from which month it was logged.

A button next to that note shows only the route that can be compared. The total at the top still counts everything in the scope. Its percentage counts only what is compared, and says so: "Business −12% vs 2025". When nothing can be compared, only the notes show.

## Months side by side

"Spending by month" gets a second, dimmer bar for the other year, unless a route is left out: the two bars would then count different things. It is left out too when an amount of that year can't be converted. The label that a screen reader hears has both amounts.

## What changed

One row per category, sorted by how much it moved: its name and route, both totals, and the difference in money. The first eight show, and a button shows the rest.

An open category explains its difference. Its expenses are grouped by name, and the difference of each name has up to two parts:

| Part            | How much                                                        |
| --------------- | --------------------------------------------------------------- |
| Not in 2025     | All of it, when only the later year has the name                |
| Not in 2026     | All of it, when only the earlier year has the name              |
| How often       | The change in the number of times, at the earlier average       |
| Amount per time | The change in the average, for the number of times in this year |

The parts always add up to the difference. A line at the top sums them for the category, such as "+$412.00: $232.00 not in 2025, $180.00 more per time". Below it are the names, biggest change first: "Example Hosting, 12 × $10.00 → 12 × $25.00".

"Not in 2025" is true whether something is new or was only called something else. "New" would be a guess.

### Which names are the same

Names are compared within a category, in this order:

1. The same letters and digits. Capitals, accents, spaces and punctuation don't count, and neither do company endings such as "Inc." or "LLC". `Example Labs Inc.` is `examplelabs`.
2. For names that are still alone: one side of a dash equals the whole other name, and only one name fits. `Example Registrar LLC – example.com` is `example.com`.

Anything else stays separate. The page says that it goes by names, so a renamed expense shows as two.

## Price changes

For each recurring charge with a charge in the year: its last price in the year against its last one before the year, or its first one in the year if it started then. Those that differ are listed with both prices, the date of the new one, and what it adds or saves per year. The biggest comes first. A series that was stopped isn't listed, because it adds nothing any more.

## Next year so far

Only on the page of the running year. It adds up the charges of every running series that fall in the next year, at their latest price, and stops at the end date of a series. The heading is the total: "2027 starts at $1,840.00". Below it are the monthly and the yearly part, and the charges by cost per year, biggest first.

It says that only charges in monthly and annual panels count.

## Currencies

Both years are converted at the latest rates, as today, so a change in the exchange rate isn't shown as a change in spending. A category with an amount that can't be converted is left out of the comparison and named, as in the Monthly review. Price changes are shown in the currency of the charge.

## Testing

- The rules for names, partly logged years and the parts of a difference are plain functions with their own tests. One checks that the parts always add up.
- The queries are tested against a real database, with deleted and hidden charges.
- The page is tested for the picker, both notes, an open category, and years without anything to compare.
- In a real browser: at phone width, with two full years of expenses, and offline.
