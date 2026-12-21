/**
 * A response as something to read: for the review page before submitting, and for `mode: "display"`.
 * Every answer becomes lines of text, whatever the question type.
 */
import { own, OTHER_CHOICE, otherKey, resolveChoiceLists, textOf, type Answers, type Page, type Panel, type Question, type RepeatItem, type Survey } from "@kvesto/schema";
import type { ItemLogic, SurveyLogic } from "./logic.js";
import { repeatItems } from "./logic.js";
import { formatAnswer, formatComputed, pipeText, type PipeOptions } from "./piping.js";

/** One question and its answer. A repeating panel has `items` instead of lines. */
export interface ReviewEntry {
  id: string;
  title: string;
  /** The answer, one line for most questions. Empty when not answered. */
  lines: string[];
  /** For a repeating panel: its items, each with the entries of its questions. */
  items?: { title: string; entries: ReviewEntry[] }[];
}

/** One page of the survey, with the questions the respondent sees. */
export interface ReviewPage {
  pageIndex: number;
  title: string;
  entries: ReviewEntry[];
}

export interface ReviewLabels {
  yes: string;
  no: string;
  itemTitle: string;
  gridRow: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The answer to a question as lines of text. Empty for no answer. */
export function answerLines(q: Question, value: unknown, answers: Answers, labels: Pick<ReviewLabels, "yes" | "no" | "gridRow">, options: PipeOptions = {}): string[] {
  if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) return [];
  const pipe = { ...options, yes: labels.yes, no: labels.no };
  switch (q.type) {
    case "matrix": {
      if (!isRecord(value)) return [];
      return q.rows.flatMap((row) => {
        const cell = own(value, row.value);
        const text = formatAnswer(q, value, [row.value], pipe);
        return cell === undefined ? [] : [`${textOf(row.label)}: ${text}`];
      });
    }
    case "grid": {
      if (!isRecord(value)) return [];
      const rows = new Map(q.rows.map((r) => [r.value, textOf(r.label)]));
      let added = 0;
      return Object.entries(value).flatMap(([row, cells]) => {
        if (!isRecord(cells)) return [];
        const name = rows.get(row) ?? labels.gridRow.replace("{n}", String(++added));
        const parts = q.columns.flatMap((c) => (cells[c.value] === undefined || cells[c.value] === "" ? [] : [`${textOf(c.label)}: ${formatAnswer(q, value, [row, c.value], pipe)}`]));
        return parts.length ? [`${name}: ${parts.join(", ")}`] : [];
      });
    }
    case "multi-text":
      return isRecord(value) ? q.items.flatMap((item) => (typeof value[item.value] === "string" && value[item.value] !== "" ? [`${textOf(item.label)}: ${String(value[item.value])}`] : [])) : [];
    case "ranking":
      return Array.isArray(value) ? value.map((v, i) => `${i + 1}. ${formatAnswer(q, v, [], pipe)}`) : [];
    case "constant-sum":
      return isRecord(value) ? q.choices.flatMap((c) => (value[c.value] === undefined || value[c.value] === "" ? [] : [`${textOf(c.label)}: ${String(value[c.value])}`])) : [];
    case "card-sort":
      return isRecord(value) ? q.cards.flatMap((c) => (value[c.value] === undefined ? [] : [`${textOf(c.label)}: ${formatAnswer(q, value, [c.value], pipe)}`])) : [];
    case "maxdiff":
      return isRecord(value) ? Object.keys(value).sort((a, b) => Number(a) - Number(b)).map((set) => `${set}. ${formatAnswer(q, value, [set], pipe)}`) : [];
    case "file":
    case "signature":
    case "recording":
      return Array.isArray(value) ? value.map((f) => (isRecord(f) && typeof f.name === "string" ? f.name : "")).filter(Boolean) : [];
    case "computed":
      return [formatComputed(q, value as never)];
    default: {
      const text = formatAnswer(q, value, [], pipe);
      if (!text) return [];
      // The text typed into "Other" goes with the choice.
      const other = answers[otherKey(q.id)];
      const picked = Array.isArray(value) ? value.includes(OTHER_CHOICE) : value === OTHER_CHOICE;
      return [picked && typeof other === "string" && other ? `${text} (${other})` : text];
    }
  }
}

/**
 * The questions a respondent sees, page by page, with their answers: hidden pages, panels and questions are left
 * out, the questions of a repeating panel come with each item, and a question not answered has no lines.
 */
export function reviewPages(survey: Survey, logic: SurveyLogic, labels: ReviewLabels, options: PipeOptions = {}): ReviewPage[] {
  // A survey straight from `SurveySchema.parse` may still hold `choices: { list }`.
  survey = resolveChoiceLists(survey);
  const title = (text: unknown, answers: Answers, item?: Answers) =>
    pipeText(textOf(text as string), survey, answers, { ...options, ...(item ? { item } : {}) });
  const entries = (elements: readonly Page["elements"][number][], answers: Answers, source: Answers, item: ItemLogic | undefined, panels: Set<string>, questions: Set<string>, items: Record<string, ItemLogic[]>, raw: Answers | RepeatItem): ReviewEntry[] =>
    elements.flatMap((el): ReviewEntry[] => {
      if (el.type === "content" || el.type === "image") return [];
      if (el.type === "panel") {
        const panel = el as Panel;
        if (!panels.has(panel.id)) return [];
        if (!panel.repeat) return entries(panel.elements, answers, source, item, panels, questions, items, raw);
        const list = repeatItems(own(raw as Answers, panel.id));
        const logics = items[panel.id] ?? [];
        return [
          {
            id: panel.id,
            title: panel.title ? title(panel.title, answers, item?.answers) : panel.id,
            lines: [],
            items: list.map((rawItem, i) => {
              const il = logics[i];
              const itemTitle = pipeText(textOf(panel.repeat?.itemTitle ?? labels.itemTitle).replaceAll("{n}", String(i + 1)), survey, answers, { ...options, item: il?.answers });
              return {
                title: itemTitle,
                entries: il ? entries(panel.elements, answers, il.answers, il, il.visiblePanels, il.visibleQuestions, il.items, rawItem) : [],
              };
            }),
          },
        ];
      }
      const q = el as Question;
      if (!questions.has(q.id)) return [];
      return [{ id: q.id, title: title(q.title, answers, item?.answers), lines: answerLines(q, own(source, q.id), source, labels, { ...options, ...(item ? { item: item.answers } : {}) }) }];
    });
  return survey.pages.flatMap((page, pageIndex): ReviewPage[] => {
    if (!logic.visiblePages.has(page.id)) return [];
    const list = entries(page.elements, logic.answers, logic.answers, undefined, logic.visiblePanels, logic.visibleQuestions, logic.items, logic.answers);
    return list.length ? [{ pageIndex, title: page.title ? title(page.title, logic.answers) : "", entries: list }] : [];
  });
}
