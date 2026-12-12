# @kvesto/ui-kits

Class maps that style the [Kvesto](https://github.com/pavlovt/kvesto) survey form with Tailwind CSS utilities or
shadcn/ui's design tokens, instead of `@kvesto/core/styles.css`.

```sh
npm install @kvesto/ui-kits @kvesto/core
```

```ts
import { mountSurvey } from "@kvesto/core";
import { shadcnKit, tailwindKit } from "@kvesto/ui-kits";

mountSurvey(el, { survey, classes: shadcnKit }); // or tailwindKit
```

The renderer keeps its `kv-` class names; the `classes` render option adds the kit's classes to every element that has
one, and keeps them right as the markup changes (an invalid field gets the error border, a new repeated item is
styled). Form controls have no class of their own, so the kits match them with CSS selectors.

Tailwind builds only the classes it finds in your sources. In Tailwind v4, add this to your CSS:

```css
@source "../node_modules/@kvesto/ui-kits/dist";
```

- `tailwindKit`: plain colours (gray, blue, red) with `dark:` variants.
- `shadcnKit`: `bg-primary`, `text-muted-foreground`, `border-input`, `ring-ring`, `text-destructive` and the other
  tokens of a shadcn/ui setup, so the form follows your theme.
- `extendKit(kit, { "kv-title": "text-4xl" })` changes single entries; `KIT_KEYS` lists what the kits cover.

MIT licensed.
