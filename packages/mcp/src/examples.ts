import { getTemplate } from "@kvesto/core";

/** A quiz: scored questions with the right answers, a pass mark and feedback. */
const quiz = {
  schemaVersion: 1,
  id: "geography-quiz",
  title: "Geography quiz",
  settings: { quiz: { showScore: true, showCorrect: true, passMark: 0.6 } },
  pages: [
    {
      id: "questions",
      elements: [
        {
          id: "capital",
          type: "single-choice",
          title: "What is the capital of France?",
          required: true,
          choices: [
            { value: "paris", label: "Paris" },
            { value: "lyon", label: "Lyon" },
            { value: "nice", label: "Nice" },
          ],
          correctAnswer: "paris",
          points: 1,
          feedback: { correct: "Yes.", wrong: "It is Paris." },
        },
        {
          id: "oceans",
          type: "multiple-choice",
          title: "Which of these are oceans?",
          choices: [
            { value: "atlantic", label: "Atlantic" },
            { value: "pacific", label: "Pacific" },
            { value: "caspian", label: "Caspian" },
          ],
          correctAnswer: ["atlantic", "pacific"],
          points: 2,
          partialCredit: true,
        },
        { id: "flat", type: "boolean", title: "The Earth is flat.", correctAnswer: false },
      ],
    },
  ],
};

/** The use cases `survey_examples` has a survey for: the starter templates of `@kvesto/core`, plus a quiz. */
const EXAMPLES: Record<string, { description: string; survey: () => unknown }> = {
  feedback: { description: "Customer feedback: a satisfaction rating, what worked, what to improve, and a follow-up question that shows only when asked.", survey: () => getTemplate("customer-feedback")!.survey },
  nps: { description: "Net Promoter Score: a 0 to 10 rating with a reason that depends on the score.", survey: () => getTemplate("nps")!.survey },
  quiz: { description: "A quiz: right answers, points, partial credit, feedback and a pass mark.", survey: () => quiz },
  registration: { description: "Event registration: name and email, a choice, dietary needs that show only when relevant, and consent.", survey: () => getTemplate("event-registration")!.survey },
};

export const USE_CASES = Object.keys(EXAMPLES);

/** The use cases with a line each. */
export const listExamples = () => USE_CASES.map((useCase) => ({ useCase, description: EXAMPLES[useCase]!.description }));

/** A copy of the survey for a use case, or undefined when there is none. */
export const exampleSurvey = (useCase: string): unknown => (Object.hasOwn(EXAMPLES, useCase) ? structuredClone(EXAMPLES[useCase]!.survey()) : undefined);
