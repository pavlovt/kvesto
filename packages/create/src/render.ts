/**
 * The template language: `{{key}}` is replaced for the keys we know (other `{{ … }}`, such as Vue's, stay as they
 * are), and a line holding only `{{#if flag}}`, `{{#unless flag}}` or `{{/if}}` / `{{/unless}}` switches the lines
 * between them on or off. Blocks nest. The same line markers work inside an inline run of text too: `{{#if x}}a{{/if}}`.
 */
export interface RenderContext {
  values: Record<string, string>;
  flags: Record<string, boolean>;
}

const BLOCK = /\{\{#(if|unless) (\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/;

export function render(text: string, ctx: RenderContext): string {
  let out = text;
  // Whole-line markers first: take the line break with them so no blank lines are left behind.
  const stack: boolean[] = [];
  const lines = out.split(/(?<=\n)/);
  const kept: string[] = [];
  for (const line of lines) {
    const m = /^[ \t]*\{\{(#(if|unless) (\w+)|\/(if|unless))\}\}[ \t]*\r?\n?$/.exec(line);
    if (m) {
      if (m[2]) {
        const flag = ctx.flags[m[3]!];
        if (flag === undefined) throw new Error(`Unknown template flag "${m[3]}"`);
        stack.push(m[2] === "if" ? flag : !flag);
      } else {
        if (!stack.length) throw new Error("Unbalanced {{/if}} in a template");
        stack.pop();
      }
      continue;
    }
    if (stack.every(Boolean)) kept.push(line);
  }
  if (stack.length) throw new Error("A {{#if}} in a template is never closed");
  out = kept.join("");
  // Inline blocks.
  for (let m = BLOCK.exec(out); m; m = BLOCK.exec(out)) {
    const flag = ctx.flags[m[2]!];
    if (flag === undefined) throw new Error(`Unknown template flag "${m[2]}"`);
    out = out.slice(0, m.index) + ((m[1] === "if") === flag ? m[3] : "") + out.slice(m.index + m[0].length);
  }
  return out.replace(/\{\{(\w+)\}\}/g, (all, key: string) => ctx.values[key] ?? all);
}
