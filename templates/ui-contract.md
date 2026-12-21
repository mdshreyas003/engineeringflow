# UI contract: {{title}}

Work item: {{type}} {{id}}. Spec: `spec.md`. Mock: `ui/mock.html` and its screenshots in `screenshots/mock-*.png`.
Catalogue: the product repo's `.claude/product-interaction/app/UI.md`.

Every row has an id `UI-<n>`, numbered once across the whole file and never reused; journeys, the verify checklist
and the reviewer cite it. Put `visual` in **Tags** when a row needs a screenshot compared with the mock by eye.
Copy is never paraphrased: give the resource key and the exact English and German text. Delete the example rows.

## Screens and entry points

Where the user meets this change: the route, and the clicks from the start page.

| Id | Screen | Route | How to reach it | Tags |
|---|---|---|---|---|
| UI-<n> | Machine overview | `/web/ddqm/machines/{id}` | Machines → select a machine | |

## Components

One row per element on the screen. **Rule** names the UI.md rule it follows ("Pick one of many with search"), or
says `new pattern:` with why no rule fits. A new pattern needs the developer's explicit approval and is then added to
UI.md. **Reuse** names the existing DDQM component or the MudBlazor component it is built from.

| Id | Element | Rule (UI.md) or new pattern | Reuse | Tags |
|---|---|---|---|---|
| UI-<n> | Upload button in the toolbar | Toolbar action | `MudButton` as in `MachineFingerprintOverview` | |

## States

Each state the screen can be in: what is visible, what is hidden or disabled, and the exact copy.

| Id | State | Visible | Copy key | EN | DE | Tags |
|---|---|---|---|---|---|---|
| UI-<n> | empty | table hidden, empty message | `NoTracesYet` | No traces yet | Noch keine Traces | visual |
| UI-<n> | loading | | | | | |
| UI-<n> | populated | | | | | |
| UI-<n> | error | | | | | |
| UI-<n> | disabled | | | | | |
| UI-<n> | permission (read-only user) | | | | | |

## Interactions

Action and result, both directions: open and close, select and deselect, add and remove, cancel as well as confirm.
Name what persists after a reload.

| Id | Action | Result | Reverse action | Result | Persists after reload | Tags |
|---|---|---|---|---|---|---|
| UI-<n> | Click Upload | dialog opens with the file picker focused | Cancel or Esc | dialog closes, nothing saved | no | |

## Layout rules

Order, alignment, sizes, and what must not move or resize when state changes.

| Id | Rule | Tags |
|---|---|---|
| UI-<n> | The chart keeps its height when the speed row is absent | visual |

## Out of scope

What must stay exactly as it is. Each row is checked to be unchanged.

| Id | Unchanged | Tags |
|---|---|---|
| UI-<n> | The axis history chart and its toolbar | |

## Open questions

Anything not settled, with the assumption the build will make. Empty before approval.
