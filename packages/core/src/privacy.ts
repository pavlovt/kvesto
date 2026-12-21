/** Masking personal data (questions marked `pii`) in responses. */
import { otherKey, walkElements, type Answers, type Survey, type SurveyResponse } from "@kvesto/schema";
import { answerFacts, mapAnswersAt, type AnswerFacts } from "./answer-facts.js";

/** What a masked answer shows. */
export const MASKED = "[redacted]";

/** The ids of the survey's `pii` questions, including those inside repeating panels. */
export function piiQuestions(survey: Survey): Set<string> {
  const ids = new Set<string>();
  walkElements(survey, (el) => {
    if ("pii" in el && el.pii) {
      ids.add(el.id);
      if ("other" in el && el.other) ids.add(otherKey(el.id));
    }
  });
  return ids;
}

/**
 * The answers with every `pii` answer (also inside repeat items) replaced by `MASKED`. What is a repeating panel's list
 * and what is one question's answer comes from the survey (`facts`), not from the shape of the value. A key the survey
 * no longer has (an older version stored it) is searched to any depth, so a removed panel's `pii` answers stay masked.
 */
export function maskAnswers(survey: Survey, answers: Answers, pii = piiQuestions(survey), facts?: AnswerFacts): Answers {
  if (!pii.size) return answers;
  return mapAnswersAt(answers, pii, facts ?? answerFacts(survey), (v) => (v === "" ? v : MASKED), "deep") as Answers;
}

/** The response with its `pii` answers masked. */
export function maskResponse<T extends Pick<SurveyResponse, "answers">>(survey: Survey, response: T, pii = piiQuestions(survey), facts?: AnswerFacts): T {
  return pii.size ? { ...response, answers: maskAnswers(survey, response.answers, pii, facts) } : response;
}
