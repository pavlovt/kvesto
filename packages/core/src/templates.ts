/**
 * Starter surveys for the common cases. Each is a complete survey document: take one with `getTemplate(id)` (a
 * fresh copy, safe to edit), change its `id`, and save it. The editor offers them on its Templates tab.
 */
import type { SurveyInput } from "@kvesto/schema";

export interface SurveyTemplate {
  /** The template's id, which is also its survey's id. */
  id: string;
  name: string;
  /** One line about what it is for. */
  description: string;
  survey: SurveyInput;
}

const TEMPLATES: SurveyTemplate[] = [
  {
    id: "customer-feedback",
    name: "Customer feedback",
    description: "Satisfaction, what worked, what to improve. Two minutes.",
    survey: {
      schemaVersion: 1,
      id: "customer-feedback",
      title: "How are we doing?",
      description: "Two minutes. Your answers help us improve.",
      pages: [
        {
          id: "experience",
          title: "Your experience",
          elements: [
            { id: "csat", type: "rating", title: "How satisfied are you with our service?", min: 1, max: 5, metric: "csat", lowLabel: "Very dissatisfied", highLabel: "Very satisfied", required: true },
            {
              id: "liked",
              type: "multiple-choice",
              title: "What did you like?",
              choices: [
                { value: "quality", label: "Quality" },
                { value: "price", label: "Price" },
                { value: "support", label: "Support" },
                { value: "speed", label: "Speed" },
              ],
              other: { label: "Something else" },
            },
            { id: "improve", type: "comment", title: "What could we do better?", visibleIf: { question: "csat", op: "lte", value: 3 } },
            { id: "comments", type: "comment", title: "Anything else you would like to tell us?" },
          ],
        },
        {
          id: "contact",
          title: "Stay in touch",
          elements: [
            { id: "follow-up", type: "boolean", title: "May we contact you about your answers?" },
            { id: "email", type: "text", inputType: "email", title: "Your email", autocomplete: "email", required: true, visibleIf: { question: "follow-up", op: "eq", value: true } },
          ],
        },
      ],
    },
  },
  {
    id: "nps",
    name: "Net Promoter Score",
    description: "The standard 0 to 10 question, with a follow-up that depends on the score.",
    survey: {
      schemaVersion: 1,
      id: "nps",
      title: "Would you recommend us?",
      pages: [
        {
          id: "score",
          elements: [
            { id: "nps", type: "rating", title: "How likely are you to recommend us to a friend or colleague?", min: 0, max: 10, metric: "nps", lowLabel: "Not at all likely", highLabel: "Extremely likely", required: true },
            { id: "why-high", type: "comment", title: "What do you like most about us?", visibleIf: { question: "nps", op: "gte", value: 9 } },
            { id: "why-mid", type: "comment", title: "What would make it a 9 or 10?", visibleIf: { all: [{ question: "nps", op: "gte", value: 7 }, { question: "nps", op: "lte", value: 8 }] } },
            { id: "why-low", type: "comment", title: "What went wrong, and what should we fix first?", visibleIf: { question: "nps", op: "lte", value: 6 } },
          ],
        },
      ],
      endScreens: [{ id: "thanks", title: "Thank you!", text: "Your answer helps us improve." }],
    },
  },
  {
    id: "event-registration",
    name: "Event registration",
    description: "Name, contact, ticket, dietary needs and consent.",
    survey: {
      schemaVersion: 1,
      id: "event-registration",
      title: "Register for the event",
      description: "Tell us who is coming.",
      pages: [
        {
          id: "you",
          title: "About you",
          elements: [
            { id: "name", type: "text", title: "Full name", autocomplete: "name", required: true },
            { id: "email", type: "text", inputType: "email", title: "Email", autocomplete: "email", required: true },
            { id: "phone", type: "text", inputType: "phone", title: "Phone number (optional)", autocomplete: "tel" },
            { id: "organisation", type: "text", title: "Organisation", autocomplete: "organization" },
          ],
        },
        {
          id: "attending",
          title: "Attending",
          elements: [
            {
              id: "ticket",
              type: "single-choice",
              title: "Ticket",
              required: true,
              choices: [
                { value: "standard", label: "Standard" },
                { value: "student", label: "Student" },
                { value: "online", label: "Online only" },
              ],
            },
            {
              id: "sessions",
              type: "multiple-choice",
              title: "Which sessions will you join?",
              choices: [
                { value: "keynote", label: "Keynote" },
                { value: "workshop", label: "Workshop" },
                { value: "panel", label: "Panel discussion" },
              ],
              visibleIf: { question: "ticket", op: "neq", value: "online" },
            },
            {
              id: "diet",
              type: "single-choice",
              title: "Dietary needs",
              visibleIf: { question: "ticket", op: "neq", value: "online" },
              choices: [
                { value: "none", label: "None" },
                { value: "vegetarian", label: "Vegetarian" },
                { value: "vegan", label: "Vegan" },
                { value: "allergy", label: "An allergy" },
              ],
            },
            { id: "allergy-details", type: "text", title: "Please describe it", visibleIf: { question: "diet", op: "eq", value: "allergy" } },
            { id: "access", type: "comment", title: "Is there anything we should know to make the event accessible for you?" },
          ],
        },
        {
          id: "consent",
          title: "Consent",
          elements: [{ id: "agree", type: "boolean", title: "I agree to the processing of my details to organise the event.", consent: true, required: true }],
        },
      ],
      endScreens: [{ id: "registered", title: "You are registered", text: "We will email you the details." }],
    },
  },
  {
    id: "job-application",
    name: "Job application",
    description: "Contact details, experience, a CV upload and consent.",
    survey: {
      schemaVersion: 1,
      id: "job-application",
      title: "Apply for a job",
      pages: [
        {
          id: "contact",
          title: "Contact",
          elements: [
            { id: "name", type: "text", title: "Full name", autocomplete: "name", required: true, pii: true },
            { id: "email", type: "text", inputType: "email", title: "Email", autocomplete: "email", required: true, pii: true },
            { id: "phone", type: "text", inputType: "phone", title: "Phone number", autocomplete: "tel", pii: true },
            { id: "location", type: "text", title: "City and country", autocomplete: "address-level2" },
          ],
        },
        {
          id: "experience",
          title: "Experience",
          elements: [
            {
              id: "position",
              type: "dropdown",
              title: "Position",
              required: true,
              choices: [
                { value: "engineer", label: "Engineer" },
                { value: "designer", label: "Designer" },
                { value: "support", label: "Customer support" },
                { value: "other", label: "Another role" },
              ],
            },
            { id: "years", type: "slider", title: "Years of relevant experience", min: 0, max: 20 },
            {
              id: "jobs",
              type: "panel",
              title: "Previous roles",
              repeat: { min: 0, max: 5, addLabel: "Add a role" },
              elements: [
                { id: "employer", type: "text", title: "Employer" },
                { id: "role", type: "text", title: "Role" },
              ],
            },
            { id: "cv", type: "file", title: "CV", accept: ["application/pdf"], maxFiles: 1, required: true, pii: true },
            { id: "about", type: "comment", title: "Why do you want this job?" },
          ],
        },
        {
          id: "consent",
          title: "Consent",
          elements: [{ id: "agree", type: "boolean", title: "I agree that my application is stored and processed for this recruitment.", consent: true, required: true }],
        },
      ],
      endScreens: [{ id: "sent", title: "Application sent", text: "We will get back to you." }],
    },
  },
];

/** The starter surveys: customer feedback, NPS, event registration and a job application. */
export const surveyTemplates: readonly SurveyTemplate[] = TEMPLATES;

/** A copy of a template (safe to edit), or undefined for an unknown id. */
export function getTemplate(id: string): SurveyTemplate | undefined {
  const found = TEMPLATES.find((t) => t.id === id);
  return found ? { ...found, survey: structuredClone(found.survey) } : undefined;
}
