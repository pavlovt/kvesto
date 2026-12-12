/**
 * Typed answers: write a survey as a TypeScript constant with `defineSurvey`, and `InferAnswers<typeof survey>`
 * is the type of its answers, with the choices as literal unions and the items of a repeating panel as arrays.
 * Nothing here runs: it only gives the compiler the shape of the survey.
 */
import type { FileAnswer, LocationAnswer } from "@kvesto/schema";

/** What `defineSurvey` accepts: the part of a survey the types read. The full check is `createSurvey`'s. */
export interface TypedSurveyShape {
  readonly schemaVersion: number;
  readonly id: string;
  readonly title: unknown;
  readonly choiceLists?: Readonly<Record<string, readonly { readonly value: string }[]>>;
  readonly pages: readonly { readonly id: string; readonly elements: readonly { readonly id: string; readonly type: string }[] }[];
}

/**
 * Returns the survey as it is, with its literal types kept, so `InferAnswers<typeof survey>` can read them.
 * ```ts
 * const survey = defineSurvey({ schemaVersion: 1, id: "poll", title: "Poll", pages: [...] });
 * type Answers = InferAnswers<typeof survey>;
 * ```
 */
export function defineSurvey<const S extends TypedSurveyShape>(survey: S): S {
  return survey;
}

type Values<L> = L extends readonly { readonly value: infer V }[] ? V : never;

/** The values a choice question offers: written in it, or in a shared list. Remote and carried choices are plain strings. */
type ChoiceValue<Q, S> = Q extends { readonly choicesFrom: unknown }
  ? string
  : Q extends { readonly choices: { readonly list: infer N extends string } }
    ? S extends { readonly choiceLists: infer Lists }
      ? N extends keyof Lists
        ? Values<Lists[N]>
        : string
      : string
    : Q extends { readonly choices: infer C }
      ? Values<C>
      : string;

type WithOther<Q, V> = Q extends { readonly other: object } ? V | "_other" : V;

type CellType<C> = C extends { readonly cellType: "number" } ? number : C extends { readonly cellType: "boolean" } ? boolean : string;

/** The answer to one question (or the items of a repeating panel). */
type Answer<Q, S> = Q extends { readonly type: "text"; readonly mask: { readonly type: "number" | "currency" } }
  ? number
  : Q extends { readonly type: "text" | "comment" }
    ? string
    : Q extends { readonly type: "single-choice" | "dropdown" }
      ? WithOther<Q, ChoiceValue<Q, S>>
      : Q extends { readonly type: "multiple-choice" }
        ? WithOther<Q, ChoiceValue<Q, S>>[]
        : Q extends { readonly type: "ranking" }
          ? ChoiceValue<Q, S>[]
          : Q extends { readonly type: "tags"; readonly allowCustom: true }
            ? string[]
            : Q extends { readonly type: "tags" }
              ? ChoiceValue<Q, S>[]
              : Q extends { readonly type: "image-choice"; readonly multiple: true }
                ? ChoiceValue<Q, S>[]
                : Q extends { readonly type: "image-choice" }
                  ? ChoiceValue<Q, S>
                  : Q extends { readonly type: "rating" | "slider" }
                    ? number
                    : Q extends { readonly type: "boolean" }
                      ? boolean
                      : Q extends { readonly type: "matrix"; readonly rows: infer R; readonly columns: infer C }
                        ? { [K in Values<R> & string]?: Q extends { readonly multiple: true } ? Values<C>[] : Values<C> }
                        : Q extends { readonly type: "grid"; readonly columns: infer C }
                          ? Record<string, { [K in Extract<C, readonly unknown[]>[number] as K extends { readonly value: infer V extends string } ? V : never]?: CellType<K> }>
                          : Q extends { readonly type: "multi-text"; readonly items: infer I }
                            ? { [K in Values<I> & string]?: string }
                            : Q extends { readonly type: "file" | "signature" | "recording" }
                              ? FileAnswer[]
                              : Q extends { readonly type: "location" }
                                ? LocationAnswer
                                : Q extends { readonly type: "barcode" }
                                  ? { text: string; format?: string }
                                  : Q extends { readonly type: "constant-sum"; readonly choices: infer C }
                                    ? { [K in Values<C> & string]?: string }
                                    : Q extends { readonly type: "hotspot"; readonly multiple: true; readonly regions: infer R }
                                      ? Values<R>[]
                                      : Q extends { readonly type: "hotspot"; readonly regions: infer R }
                                        ? Values<R>
                                        : Q extends { readonly type: "card-sort"; readonly cards: infer C; readonly groups: infer G }
                                          ? { [K in Values<C> & string]?: Values<G> }
                                          : Q extends { readonly type: "maxdiff" }
                                            ? Record<string, ChoiceValue<Q, S>[]>
                                            : Q extends { readonly type: "panel"; readonly elements: readonly unknown[] }
                                              ? Shape<Q["elements"][number], S>[]
                                              : unknown;

/** The questions of some elements: panels that don't repeat are looked through, and blocks and computed values have no answer. */
type Flat<E> = E extends { readonly type: "panel"; readonly repeat: object }
  ? E
  : E extends { readonly type: "panel"; readonly elements: readonly unknown[] }
    ? Flat<E["elements"][number]>
    : E extends { readonly type: "content" | "image" | "computed" }
      ? never
      : E;

/** Does the answer have to be there? A required question, or a panel that repeats at least once. */
type IsRequired<E> = E extends { readonly required: true }
  ? true
  : E extends { readonly type: "panel"; readonly repeat: { readonly min: infer M } }
    ? M extends 0
      ? false
      : M extends number
        ? true
        : false
    : false;

type Shape<Elements, S> = { [E in Flat<Elements> as IsRequired<E> extends true ? E["id" & keyof E] & string : never]: Answer<E, S> } & {
  [E in Flat<Elements> as IsRequired<E> extends true ? never : E["id" & keyof E] & string]?: Answer<E, S>;
};

type Simplify<T> = { [K in keyof T]: T[K] } & {};
type SimplifyDeep<T> = T extends readonly (infer U)[] ? SimplifyDeep<U>[] : T extends FileAnswer ? T : T extends object ? { [K in keyof T]: SimplifyDeep<T[K]> } & {} : T;

/**
 * The answers of a survey written with `defineSurvey`. A required question (and a repeating panel with a minimum)
 * is a required key, everything else is optional; choices are the literal values, a repeating panel is an array of
 * its items' answers, `other` adds `"_other"`.
 */
export type InferAnswers<S extends TypedSurveyShape> = SimplifyDeep<Simplify<Shape<S["pages"][number]["elements"][number], S>>>;
