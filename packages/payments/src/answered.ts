// Kept the same in @kvesto/scheduling (src/answered.ts): change both together.
import { itemKeyOf, repeatItems, walkElements, type Answers, type CustomQuestion, type ItemPath, type Survey } from "@kvesto/core";

/** One answer of a question of some type: where it is (`key`) and what it holds. */
export interface Answered {
  question: CustomQuestion;
  /** The question's id at the top, `panel.0.question` inside an item (`outer.1.inner.0.question` deeper). */
  key: string;
  value: unknown;
}

/**
 * Every answer of the questions of `type`, at the top and in every item of the repeating panels around them, at any
 * depth (`answers[panel][i][question]`, `answers[outer][i][inner][j][question]`). A question inside a repeating panel
 * that was also answered at the top is listed there too, so no answer goes unchecked.
 */
export function answersOfType(survey: Survey, answers: Answers, type: string): Answered[] {
  const found: Answered[] = [];
  walkElements(survey, (el, at) => {
    if (el.type !== type) return;
    const question = el as CustomQuestion;
    const repeats = at.repeats ?? [];
    const top = (answers as Record<string, unknown>)[question.id];
    if (repeats.length && top != null) found.push({ question, key: question.id, value: top });
    const visit = (scope: Record<string, unknown>, depth: number, path: ItemPath) => {
      if (depth === repeats.length) {
        const value = scope[question.id];
        if (value != null) found.push({ question, key: path.length ? itemKeyOf(path, question.id) : question.id, value });
        return;
      }
      const panel = repeats[depth]!;
      repeatItems(scope[panel] as never).forEach((item, index) => visit(item as Record<string, unknown>, depth + 1, [...path, { panel, index }]));
    };
    visit(answers as Record<string, unknown>, 0, []);
  });
  return found;
}

/**
 * The answers whose value is new: all but those that hold the same value at the same place (`key`) in the stored
 * response (an edited one). A value moved to, or copied into, another question or item is new there.
 */
export function freshAnswers(survey: Survey, answers: Answers, type: string, stored?: Answers): Answered[] {
  const kept = new Map(stored ? answersOfType(survey, stored, type).map((a) => [a.key, String(a.value)]) : []);
  return answersOfType(survey, answers, type).filter((a) => kept.get(a.key) !== String(a.value));
}
