import { formatLocation } from "../../src/location.js";
import { repeatItems, resolveLogic } from "../../src/logic.js";
import { questionType } from "../../src/question-types.js";
import { own, OTHER_CHOICE, otherKey, allQuestions, localizeSurvey, textOf, walkElements, type LocalizedText, type AnswerValue, type GridAnswer, type MatrixAnswer, type FileAnswer, type Question, type Survey, type SurveyResponse } from "@kvesto/schema";

export interface MatrixRowSummary {
  value: string;
  label: string;
  answered: number;
  counts: { value: string; label: string; count: number }[];
}

/** One cell column of a grid row. */
export interface GridCellSummary {
  value: string;
  label: string;
  answered: number;
  /** Number columns. */
  average?: number;
  /** Dropdown and boolean columns. */
  counts?: { value: string; label: string; count: number }[];
}

export interface GridRowSummary {
  value: string;
  label: string;
  /** Responses (or items) with anything filled in this row. */
  answered: number;
  columns: GridCellSummary[];
}

export interface RankingSummary {
  value: string;
  label: string;
  /** Mean position, 1 = ranked first. */
  averageRank: number;
  /** How many respondents put this item first. */
  firstPlace: number;
}

/** The average share of a constant-sum question's total that an option got. */
export interface ShareSummary {
  value: string;
  label: string;
  /** Mean share over the answers (options left out count as 0). */
  average: number;
  /** The mean share as a percentage of the question's total. */
  percent: number;
}

/** A MaxDiff option's score: how often it was picked best and worst, out of the times it was shown. */
export interface MaxDiffSummary {
  value: string;
  label: string;
  shown: number;
  best: number;
  worst: number;
  /** `(best - worst) / shown`, from -1 to 1: the usual best-worst score. 0 when never shown. */
  score: number;
}

/** A panel around a summarized question. */
export interface PanelHeading {
  id: string;
  title?: string;
}

/** A standard score for a rating question with a `metric`. */
export interface MetricSummary {
  type: "nps" | "csat" | "ces" | "likert";
  /** NPS: -100 to 100. CSAT and Likert: the % in the top two points. CES: the average. */
  score: number;
  unit: "points" | "%" | "avg";
  /** The groups the score is made of, each as a share of the answers (0 to 100). */
  parts: { key: string; count: number; percent: number }[];
}

export interface QuestionSummary {
  question: Question;
  /** The panels the question sits in, outermost first (for group headings). Empty when it is not in a panel. */
  panels: PanelHeading[];
  /** For questions inside a repeating panel: that panel's id. Counts are then over all items, not responses. */
  repeat?: string;
  answered: number;
  /** For choice, dropdown, boolean and rating questions: count per option. */
  counts?: { value: string; label: string; count: number }[];
  /** For rating questions, and computed questions with numbers. */
  average?: number;
  /** For rating questions with a `metric`: the standard score. */
  metric?: MetricSummary;
  /** For text and comment questions: the most recent answers. */
  samples?: string[];
  /** For choice questions with an "Other": the most recent texts typed into it. */
  otherTexts?: string[];
  /** For matrix questions: column counts per row. */
  matrix?: MatrixRowSummary[];
  /** For grid questions: per row, a summary of each column. */
  grid?: GridRowSummary[];
  /** For ranking questions: items ordered by average rank, best first. */
  ranking?: RankingSummary[];
  /** For constant-sum questions: the average share of each option, largest first. */
  shares?: ShareSummary[];
  /** For MaxDiff questions: each option's best-worst score, highest first. */
  maxdiff?: MaxDiffSummary[];
  /** For file questions: the most recent files, and how many were uploaded in total. */
  files?: FileAnswer[];
  fileCount?: number;
}

/** Aggregate responses per question. Used by the dashboard; handy for custom reports too. */
export function summarizeResponses(survey: Survey, responses: SurveyResponse[], sampleSize = 5, locale?: string): QuestionSummary[] {
  // Labels in the requested locale (or the survey's default one).
  survey = localizeSurvey(survey, locale);
  const headings = new Map<string, PanelHeading>();
  const panelsOf = new Map<string, PanelHeading[]>();
  const repeatOf = new Map<string, string>();
  /** The repeating panels around each question, outermost first. */
  const chainOf = new Map<string, string[]>();
  walkElements(survey, (el, at) => {
    if (el.type === "panel") headings.set(el.id, { id: el.id, ...(el.title ? { title: textOf(el.title) } : {}) });
    else panelsOf.set(el.id, at.panels.map((id) => headings.get(id)!));
    if (at.repeats) {
      repeatOf.set(el.id, at.repeats.at(-1)!);
      chainOf.set(el.id, at.repeats);
    }
  });
  // A question inside a repeating panel is summarised over every item of every response.
  const answersTo = (questionId: string, key = questionId): (AnswerValue | undefined)[] => {
    const chain = chainOf.get(questionId);
    if (!chain) return responses.map((r) => own(r.answers, key));
    // Every item of the outer panel, and every item of the panel inside it.
    return responses.flatMap((r) => {
      let items = repeatItems(r.answers[chain[0]!]);
      for (const inner of chain.slice(1)) items = items.flatMap((item) => repeatItems(own(item, inner)));
      return items.map((item) => own(item, key));
    });
  };
  return allQuestions(survey)
    .map((question) => {
      const values = answersTo(question.id).filter((v) => v !== undefined && v !== null && v !== "");
      const summary: QuestionSummary = {
        question,
        panels: panelsOf.get(question.id) ?? [],
        ...(repeatOf.has(question.id) ? { repeat: repeatOf.get(question.id)! } : {}),
        answered: values.length,
      };

      const tally = (options: { value: string; label: string | LocalizedText }[], key: (v: unknown) => string[]) => {
        const counts = new Map(options.map((o) => [o.value, 0]));
        for (const v of values) for (const k of key(v)) if (counts.has(k)) counts.set(k, counts.get(k)! + 1);
        return options.map((o) => ({ value: o.value, label: textOf(o.label), count: counts.get(o.value)! }));
      };

      switch (question.type) {
        case "single-choice":
        case "dropdown":
        case "multiple-choice":
          summary.counts = tally(
            question.other ? [...question.choices, { value: OTHER_CHOICE, label: question.other.label === undefined ? "Other" : textOf(question.other.label) }] : question.choices,
            (v) => (Array.isArray(v) ? v : [String(v)]),
          );
          if (question.other) {
            const texts = answersTo(question.id, otherKey(question.id)).filter((t): t is string => typeof t === "string" && t !== "");
            if (texts.length) summary.otherTexts = texts.slice(-sampleSize).reverse();
          }
          break;
        case "boolean":
          summary.counts = tally(
            [
              { value: "true", label: textOf(question.labelTrue) || "Yes" },
              { value: "false", label: textOf(question.labelFalse) || "No" },
            ],
            (v) => [String(v)],
          );
          break;
        case "rating": {
          const opts = Array.from({ length: question.max - question.min + 1 }, (_, i) => String(question.min + i));
          summary.counts = tally(opts.map((o) => ({ value: o, label: o })), (v) => [String(v)]);
          const nums = values.filter((v): v is number => typeof v === "number");
          if (nums.length) summary.average = nums.reduce((a, b) => a + b, 0) / nums.length;
          if (question.metric && nums.length) summary.metric = ratingMetric(question.metric, question.min, question.max, nums);
          break;
        }
        case "text":
        case "comment": {
          // A number or amount mask stores numbers: average them.
          const nums = values.filter((v): v is number => typeof v === "number");
          if (nums.length) summary.average = nums.reduce((a, b) => a + b, 0) / nums.length;
          summary.samples = values.slice(-sampleSize).reverse().map(String);
          break;
        }
        case "computed": {
          // Numbers get an average; anything else is shown like text.
          const nums = values.filter((v): v is number => typeof v === "number");
          if (nums.length) summary.average = nums.reduce((a, b) => a + b, 0) / nums.length;
          summary.samples = values.slice(-sampleSize).reverse().map((v) => (Array.isArray(v) ? v.join(", ") : String(v)));
          break;
        }
        case "matrix":
          summary.matrix = question.rows.map((row) => {
            const cells = values
              .map((v) => (v && typeof v === "object" && !Array.isArray(v) ? own(v as MatrixAnswer, row.value) : undefined))
              .filter((c): c is string | string[] => typeof c === "string" || Array.isArray(c));
            const counts = new Map(question.columns.map((c) => [c.value, 0]));
            for (const cell of cells) {
              for (const c of Array.isArray(cell) ? cell : [cell]) if (counts.has(c)) counts.set(c, counts.get(c)! + 1);
            }
            return {
              value: row.value,
              label: textOf(row.label),
              answered: cells.length,
              counts: question.columns.map((c) => ({ value: c.value, label: textOf(c.label), count: counts.get(c.value)! })),
            };
          });
          break;
        case "grid":
          // Rows respondents added are summed up together as one row.
          const declared = new Set(question.rows.map((r) => r.value));
          const gridRows = [
            ...question.rows.map((r) => ({ value: r.value, label: r.label, has: (k: string) => k === r.value })),
            ...(question.addRows ? [{ value: "*", label: "Added rows", has: (k: string) => !declared.has(k) }] : []),
          ];
          summary.grid = gridRows.map((row) => {
            const cellsOf = values
              .flatMap((v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v as GridAnswer).filter(([k]) => row.has(k)).map(([, cells]) => cells) : []))
              .filter((c): c is GridAnswer[string] => Boolean(c) && typeof c === "object");
            return {
              value: row.value,
              label: textOf(row.label),
              answered: cellsOf.filter((c) => Object.values(c).some((x) => x !== "")).length,
              columns: question.columns.map((col) => {
                const cells = cellsOf.map((c) => own(c, col.value)).filter((x) => x !== undefined && x !== "");
                const column: GridCellSummary = { value: col.value, label: textOf(col.label), answered: cells.length };
                if (col.cellType === "number") {
                  const nums = cells.filter((x): x is number => typeof x === "number");
                  if (nums.length) column.average = nums.reduce((a, b) => a + b, 0) / nums.length;
                } else if (col.cellType === "dropdown" || col.cellType === "boolean") {
                  const options =
                    col.cellType === "dropdown"
                      ? (col.choices ?? [])
                      : [
                          { value: "true", label: "Yes" },
                          { value: "false", label: "No" },
                        ];
                  column.counts = options.map((o) => ({ value: o.value, label: textOf(o.label), count: cells.filter((x) => String(x) === o.value).length }));
                }
                return column;
              }),
            };
          });
          break;
        case "ranking": {
          const orders = values.filter((v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string"));
          summary.ranking = question.choices
            .map((c) => {
              const positions = orders.map((o) => o.indexOf(c.value)).filter((i) => i >= 0);
              return {
                value: c.value,
                label: textOf(c.label),
                averageRank: positions.length ? positions.reduce((a, b) => a + b + 1, 0) / positions.length : 0,
                firstPlace: positions.filter((i) => i === 0).length,
              };
            })
            .sort((a, b) => a.averageRank - b.averageRank);
          break;
        }
        case "signature":
        case "recording":
        case "file": {
          const all = values.flatMap((v) => (Array.isArray(v) ? (v as FileAnswer[]).filter((f) => typeof f === "object") : []));
          summary.fileCount = all.length;
          summary.files = all.slice(-sampleSize).reverse();
          break;
        }
        case "location":
          summary.samples = values.slice(-sampleSize).reverse().map(formatLocation);
          break;
        case "barcode":
          summary.samples = values
            .slice(-sampleSize)
            .reverse()
            .map((v) => (typeof v === "object" && v !== null && "text" in v ? String(v.text) : ""));
          break;
        case "multi-text":
          summary.samples = values
            .slice(-sampleSize)
            .reverse()
            .map((v) =>
              question.items
                .map((item) => [item.label, own(v as Record<string, unknown>, item.value)] as const)
                .filter(([, x]) => typeof x === "string" && x !== "")
                .map(([label, x]) => `${label}: ${x}`)
                .join("; "),
            );
          break;
        case "slider": {
          const nums = values.filter((v): v is number => typeof v === "number");
          if (nums.length) summary.average = nums.reduce((a, b) => a + b, 0) / nums.length;
          break;
        }
        case "tags": {
          summary.counts = tally(question.choices, (v) => (Array.isArray(v) ? v.map(String) : []));
          const known = new Set(question.choices.map((c) => c.value));
          const custom = values.flatMap((v) => (Array.isArray(v) ? v.map(String).filter((x) => !known.has(x)) : []));
          if (custom.length) summary.samples = custom.slice(-sampleSize).reverse();
          break;
        }
        case "image-choice":
          summary.counts = tally(question.choices, (v) => (Array.isArray(v) ? v.map(String) : [String(v)]));
          break;
        case "constant-sum": {
          const records = values.filter((v): v is Record<string, string> => typeof v === "object" && v !== null && !Array.isArray(v));
          summary.shares = question.choices
            .map((c) => {
              const average = records.length ? records.reduce((sum, r) => sum + (Number(own(r, c.value)) || 0), 0) / records.length : 0;
              return { value: c.value, label: textOf(c.label), average, percent: (average / question.total) * 100 };
            })
            .sort((a, b) => b.average - a.average);
          break;
        }
        case "hotspot":
          summary.counts = tally(question.regions, (v) => (Array.isArray(v) ? v.map(String) : [String(v)]));
          break;
        case "card-sort":
          // Cards are the rows and groups the columns: how often each card went into each group.
          summary.matrix = question.cards.map((card) => {
            const cells = values.map((v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? own(v as MatrixAnswer, card.value) : undefined)).filter((c): c is string => typeof c === "string");
            return {
              value: card.value,
              label: textOf(card.label),
              answered: cells.length,
              counts: question.groups.map((g) => ({ value: g.value, label: textOf(g.label), count: cells.filter((c) => c === g.value).length })),
            };
          });
          break;
        case "maxdiff": {
          const tallies = new Map(question.choices.map((c) => [c.value, { shown: 0, best: 0, worst: 0 }]));
          for (const v of values) {
            if (typeof v !== "object" || v === null || Array.isArray(v)) continue;
            for (const picks of Object.values(v as MatrixAnswer)) {
              if (!Array.isArray(picks)) continue;
              picks.forEach((p, i) => {
                const t = tallies.get(p);
                if (!t) return;
                t.shown++;
                if (i === 0) t.best++;
                else if (i === 1) t.worst++;
              });
            }
          }
          summary.maxdiff = question.choices
            .map((c) => {
              const t = tallies.get(c.value)!;
              return { value: c.value, label: textOf(c.label), ...t, score: t.shown ? (t.best - t.worst) / t.shown : 0 };
            })
            .sort((a, b) => b.score - a.score);
          break;
        }
        default: {
          // A registered custom type: its own summary, or the latest answers.
          const def = questionType(question.type);
          const custom = def?.summarize?.(question, values as AnswerValue[]);
          if (custom) Object.assign(summary, custom);
          else summary.samples = values.slice(-sampleSize).reverse().map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v)));
        }
      }
      return summary;
    });
}

/** How many respondents got how far. */
export interface CompletionStats {
  /** Responses started: partial and complete. */
  started: number;
  completed: number;
  /** `completed / started`, 0 when nothing was started. */
  rate: number;
  /** Per question, in survey order: how many respondents got at least this far (answered it or anything after it) and could see it. */
  reached: { id: string; title: string; count: number }[];
}

/**
 * Completion rate and drop-off: where partial responses stopped. A response
 * counts as having reached a question when it answered that question or any
 * later one, and the question was shown to it: one that `visibleIf` (or a
 * hidden page or panel) kept from it is not reached, even when it finished.
 */
export function completionStats(survey: Survey, responses: SurveyResponse[], locale?: string): CompletionStats {
  const questions = allQuestions(localizeSurvey(survey, locale));
  const furthest = responses.map((r) => {
    let last = -1;
    questions.forEach((q, i) => {
      const v = own(r.answers, q.id);
      if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0)) last = i;
    });
    return r.status === "partial" ? last : questions.length - 1;
  });
  // The questions of a repeating panel are in each item of it, not in the survey-level logic: shown with the panel.
  const repeatOf = new Map<string, string>();
  walkElements(survey, (el, at) => {
    if (at.repeat) repeatOf.set(el.id, at.repeat);
  });
  const shown = responses.map((r) => {
    const logic = resolveLogic(survey, r.answers);
    return (id: string) => {
      const repeat = repeatOf.get(id);
      return repeat ? logic.visiblePanels.has(repeat) : logic.visibleQuestions.has(id);
    };
  });
  const completed = responses.filter((r) => r.status !== "partial").length;
  return {
    started: responses.length,
    completed,
    rate: responses.length ? completed / responses.length : 0,
    reached: questions.map((q, i) => ({ id: q.id, title: textOf(q.title), count: furthest.filter((f, j) => f >= i && shown[j]!(q.id)).length })),
  };
}

/** The score of a metric from the numbers people gave. `nums` is not empty. */
export function ratingMetric(type: MetricSummary["type"], min: number, max: number, nums: number[]): MetricSummary {
  const n = nums.length;
  const part = (key: string, test: (v: number) => boolean) => {
    const count = nums.filter(test).length;
    return { key, count, percent: Math.round((count / n) * 1000) / 10 };
  };
  const round = (x: number) => Math.round(x * 10) / 10;
  if (type === "nps") {
    const parts = [part("promoters", (v) => v >= 9), part("passives", (v) => v >= 7 && v <= 8), part("detractors", (v) => v <= 6)];
    return { type, score: round(parts[0]!.percent - parts[2]!.percent), unit: "points", parts };
  }
  if (type === "ces") {
    const parts = [part("agree", (v) => v >= max - 1), part("neutral", (v) => v > min + 1 && v < max - 1), part("disagree", (v) => v <= min + 1)];
    return { type, score: round(nums.reduce((a, b) => a + b, 0) / n), unit: "avg", parts };
  }
  // CSAT and Likert: the top two points against the bottom two.
  const parts = [part("top", (v) => v >= max - 1), part("middle", (v) => v > min + 1 && v < max - 1), part("bottom", (v) => v <= min + 1)];
  return { type, score: parts[0]!.percent, unit: "%", parts };
}

/** The quiz scores of the responses (M90): the average percent, the share that passed and how many got each score. */
export interface QuizScores {
  n: number;
  average: number;
  passRate: number | null;
  distribution: { score: number; count: number }[];
}

/** The scores of the responses that have one (`meta.quiz`, set by the server), or null when none has. */
export function quizScores(responses: SurveyResponse[]): QuizScores | null {
  const list = responses
    .map((r) => r.meta?.quiz as { score?: number; max?: number; passed?: boolean } | undefined)
    .filter((q): q is { score: number; max: number; passed?: boolean } => typeof q?.score === "number" && typeof q?.max === "number");
  if (!list.length) return null;
  const avg = list.reduce((a, q) => a + (q.max ? q.score / q.max : 0), 0) / list.length;
  const withPass = list.filter((q) => q.passed !== undefined);
  const counts = new Map<number, number>();
  for (const q of list) counts.set(q.score, (counts.get(q.score) ?? 0) + 1);
  return {
    n: list.length,
    average: Math.round(avg * 100),
    passRate: withPass.length ? Math.round((withPass.filter((q) => q.passed).length / withPass.length) * 100) : null,
    distribution: [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([score, count]) => ({ score, count })),
  };
}

/** What the results page shows, worked out by the server (`GET /surveys/{id}/summary`). */
export interface ResultsSummary {
  /** The responses summarized: those with the chosen `status`. */
  total: number;
  questions: QuestionSummary[];
  completion: CompletionStats;
  scores: QuizScores | null;
  /** Complete responses with a quality flag. */
  flagged: number;
  /** The values seen for each hidden field. */
  hidden: Record<string, string[]>;
}
