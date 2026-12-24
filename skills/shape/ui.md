# Agreeing on a UI

UI work goes wrong in what nobody wrote down: the empty list, the way back, the exact words. Settle those as `UI-n` points,
one row each.

Look at the screens the product already has, and at its UI guide if there is one. Use what is there; a component or pattern
that the product doesn't have yet needs the developer's explicit yes.

Go through these, and keep only the rows that matter for this story:

| Look at | For example |
|---|---|
| States | Nothing there yet, loading, filled, an error, no permission |
| Both directions | Open and close, select and deselect, confirm and cancel |
| What stays | After a reload, after going back, in a second tab |
| Exact words | Written out in quotes. A translation comes from a person; without one, say so in the row. |
| Keyboard and size | Tab order, Escape, a small window, a very long name |
| Unchanged | The neighbours that must stay as they are |

Write rows that someone else can check without asking: "panel opens; Escape or a second click closes it, the list is
unchanged" instead of "panel works well". When the look itself is open, show a rough mock or two instead of describing them.
