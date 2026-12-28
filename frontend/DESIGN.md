# Scrap Godown & Mill

The workspace takes its visual cues from a bench scale. A single molded face carries the weight readings. The six material stages have their own illustrated symbols. A separate card for each reading would make it harder to follow the sequence and would crowd the small screen.

```
Desktop                         Phone
rail | title          actions   menu   page    user
     | balances in six columns  title and actions
     | queues | register        balances in pairs
     |        |                 queues then register
```

Use Manrope Variable throughout, on the six sizes set in `src/style.css`, with tabular weights aligned right in tables. Headings tighten a little and small text keeps its natural spacing. Bold marks what is current, waiting or in stock. A zero balance steps back to a lighter weight. Use sentence case and keep units beside values. Titles and field labels align left. The chamber below a title contains the register, summary or form that belongs to that task.

The molded surface is #e9e9e9, light comes from #ffffff above left, shade is #c6c6c6 below right. Use #222222 for ink and #565656 for secondary text. Three accents each keep one meaning:

- Blue #1d55c0 is what to press, what is chosen, and material under way in the furnace or at a mill.
- Green #17693a is done, in stock or gained.
- Red #b3261e is lost, taken off, failed or needs attention.

`src/tone.ts` holds the mapping for statuses, stock accounts and report columns, so a queue count, its status label and its balance always agree. A zero is never colored. Color never stands alone: a word, sign or symbol says the same thing. Headings, ordinary text, gross weights and material symbols stay in ink.

On the slip the colors follow the weighing: blue gross, less red tare, leaves green net. Its state is green when final and dashed red while the tare is pending. The words and the minus and equals signs carry the same meaning on a gray printer. The QR holds the same details as plain text, never a link. `src/slip.tsx` holds both the printed slip and the shared image, so change them together. The image keeps the molded surface. On paper the relief becomes hairlines and pale tints on white. Raise panels, buttons and work that is waiting. Recess fields and selected items. One recessed well slides between menu items and between tabs. Pair depth with text, focus outlines and distinct state symbols. Keep print, PDF and QR output high contrast on white, except the shared slip image.

Keep weights still. Every motion answers an action: buttons press, the well moves to the chosen item, sheets slide in from the right and leave the same way, one sheet replacing another changes in place. Interface transitions stay under 300ms, except the 320ms sheet and the refresh turn. A short entrance plays once, on sign-in. Hover states appear only for a mouse, and reduced motion keeps the fades and drops the movement. The timings live in `src/ui-motion.css`.

A table row opens its document from anywhere in the row. Messages appear at the lower left, clear of a sheet's buttons. Preserve keyboard access, the remembered desktop rail and the separate mobile drawer.

## Design references

- [Neumorphism](https://github.com/sickn33/agentic-awesome-skills/blob/main/skills/design-it/neumorphism/SKILL.md) from Agentic Awesome Skills, CC BY 4.0. Adapted the single-surface lighting and pressed states for a gray workspace.
- [Emil Kowalski](https://github.com/emilkowalski/skills/tree/main/skills/emil-design-eng) for control feedback and motion.
- [Taste](https://github.com/Leonxlnx/taste-skill/tree/main/skills/taste-skill) for dashboard structure and responsive checks.
- [Anthropic](https://github.com/anthropics/skills/tree/main/skills/frontend-design) for visual direction and type.

