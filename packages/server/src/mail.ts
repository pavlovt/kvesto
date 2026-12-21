/**
 * Emails about responses: a notification to the survey's owners and an autoresponder to the respondent. The
 * server sends nothing itself; `createApp({ sendMail })` is where the host plugs in an SMTP client or a mail API.
 */
import { allQuestions, formatAnswer, maskResponse, own, pipeText, textOf, type Survey, type SurveyResponse } from "@kvesto/core";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Sends one email. Throw to say it failed (the server logs it and goes on: a response is never lost over mail). */
export type SendMail = (mail: Mail) => void | Promise<void>;

/** One line per answered question, `Title: answer`. Questions inside repeating panels are left out. */
function answerLines(survey: Survey, answers: SurveyResponse["answers"]): string[] {
  return allQuestions(survey).flatMap((q) => {
    const value = own(answers, q.id);
    if (value === undefined || value === null || value === "") return [];
    const text = formatAnswer(q, value);
    return text ? [`${textOf(q.title)}: ${text}`] : [];
  });
}

/** Subjects and addresses go into headers: no line breaks. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 200);

/** A plain email address, with nothing a mail library could read as a second recipient or a header. */
const EMAIL = /^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/;

/**
 * The emails a newly completed response sends: one to each owner address of `settings.notify`, and one to the
 * address in the autoresponder's question. The owners' copy never has `pii` answers (they can open the link
 * with a key that may read them); the respondent's copy has their own answers only when the survey asks for it.
 */
export function responseMails(survey: Survey, response: SurveyResponse, link?: string): Mail[] {
  const mails: Mail[] = [];
  const title = textOf(survey.title);
  const notify = survey.settings?.notify;
  if (notify) {
    const masked = maskResponse(survey, response);
    const lines = notify.includeAnswers === false ? [] : answerLines(survey, masked.answers);
    const text = [`A new response to "${title}" was submitted.`, ...(link ? ["", link] : []), ...(lines.length ? ["", ...lines] : [])].join("\n");
    for (const to of notify.to) mails.push({ to, subject: oneLine(`New response: ${title}`), text });
  }
  const auto = survey.settings?.autoresponder;
  if (auto) {
    const address = response.answers[auto.question];
    if (typeof address === "string" && EMAIL.test(address.trim())) {
      const subject = auto.subject ? pipeText(auto.subject, survey, response.answers) : `Thank you: ${title}`;
      const lines = auto.includeAnswers ? answerLines(survey, response.answers) : [];
      mails.push({
        to: address.trim(),
        subject: oneLine(subject),
        text: [pipeText(auto.message, survey, response.answers), ...(lines.length ? ["", ...lines] : [])].join("\n"),
      });
    }
  }
  return mails;
}
