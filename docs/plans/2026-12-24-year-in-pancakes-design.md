# Year in Pancakes

Planned as 1.21.0. It uses the year comparison in `2026-12-24-year-comparison-design.md`.

## Problem

The Yearly review answers questions. It doesn't give a person a moment to look back, and there is nothing in it to show a friend. A screenshot of it would show what they spent and where.

The goal is a short, playful look back that is fun to swipe through and safe to share.

## Goals

- A handful of cards that say something true and a little surprising about the year.
- A picture of each card that can be shared without showing amounts or shops.
- What will be shared is visible before it is shared.
- Made on the device. Nothing is uploaded.

## Not in this part

- **Music, sounds and video.**
- **Comparing with other people.**
- **The demo.** It has no full year of expenses.
- **A link to the cards.** Only pictures leave the device.

## The page

`/year/2026/pancakes`, opened from the Yearly review, which hands over the chosen scope. It covers the app from edge to edge, with a button to close it, which leads back to where it was opened. One card shows at a time. A person swipes, uses the arrow keys, or presses Back and Next. Dots show the place.

With **reduced motion**, cards change without sliding. A screen reader gets each card as text, with its place, such as "2 of 8".

A year with fewer than 10 expenses gets one sentence instead of cards.

## The cards

An expense is a pancake, as on the dashboard. A card without anything to say is left out.

| Card              | Says                                                                   | Left out when                   |
| ----------------- | ---------------------------------------------------------------------- | ------------------------------- |
| Cover             | "2026 in pancakes", with the stack of the year. "So far" while it runs |                                 |
| Flipped           | How many pancakes, and the busiest month                               |                                 |
| The stack         | The five largest categories as layers, the thickest at the bottom      | There is only one category      |
| The regular       | The name logged most often, and how many times                         | No name was logged three times  |
| The biggest       | The most expensive one, its month, and what it was                     |                                 |
| The quiet griddle | The longest run of days without an expense                             | It is shorter than 3 days       |
| Risen and sunk    | The category that grew most and the one that shrank most               | The two years can't be compared |
| The steady batter | How many recurring charges are running, and the oldest one             | There are none                  |
| Summary           | The best lines of the others on one card                               |                                 |

- **The year before** counts only when both years can be compared, by the rule for partly logged years. "Flipped" then adds the number of the year before.
- **Names** are matched like in What changed, so "Example Hosting, Inc." and "example hosting" are one.
- **Amounts** are converted at the latest rates. One without a rate counts as a pancake, but not toward sizes, and the cards that show sizes say so.

## Sharing

**Share this card** opens a preview of the picture with two switches, both off:

- **Show amounts.**
- **Show names,** for the regular, the biggest and the oldest recurring charge. Without it the cards say how often and when, but not what: "My biggest pancake landed in June."

Categories are always in the picture, and the preview says so. The switches keep their place while the page is open, and are off again the next time.

The picture is a PNG of 1080 × 1920 pixels. **Share** opens the share menu of the device. Where that can't take pictures, the button is **Download** instead. The picture is ready before the button can be pressed, because Safari only opens the menu right after a press.

On the page itself, everything shows, because it's the person's own device.

## One drawing for both

The card on the page and the picture are the same drawing. It gets the card and what to hide, and draws on a canvas. That way the preview can't differ from what is shared. The text for a screen reader comes from the same lines.

## The card on the dashboard

From December 15 to January 31, "Your 2026 in pancakes is ready", with a link and **Hide**. Hiding counts for that year on this device. It only shows for a year with at least 10 expenses.

## Testing

- What each card says, and when it's left out, is a plain function with its own tests.
- One test goes through every card and checks that no amount and no name is in the hidden version.
- The page is tested for moving between cards, the text for a screen reader, both switches, sharing, and a device that can't share pictures.
- In a real browser at phone and desktop size, with long names, and a look at every picture.
- On a real iPhone, by the owner: the share menu with a picture.
