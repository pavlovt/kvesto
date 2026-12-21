import { textOf, type ResponseInput, type Survey, type SurveyResponse } from "@kvesto/schema";
import { fileToDataUrl } from "../files.js";
import type { LibraryItem } from "../library.js";
import { fullQuotas } from "../quotas.js";
import { newId, type LocalSurveyStorage, type ProgressDraft, type SurveySummary } from "../storage.js";

/** Keeps everything in memory. Handy for tests, demos and previews. */
export function memoryStorage(seed: Survey[] = []): LocalSurveyStorage {
  const surveys = new Map<string, Survey>(seed.map((s) => [s.id, structuredClone(s)]));
  const responses = new Map<string, SurveyResponse[]>();
  /** Unfinished answers by `surveyId/token`. */
  const drafts = new Map<string, ProgressDraft>();
  const library = new Map<string, LibraryItem>();

  return {
    async loadSurvey(id) {
      const s = surveys.get(id);
      return s ? structuredClone(s) : null;
    },
    async saveSurvey(survey) {
      surveys.set(survey.id, structuredClone(survey));
      return structuredClone(survey);
    },
    async deleteSurvey(id) {
      surveys.delete(id);
      responses.delete(id);
    },
    async listSurveys(): Promise<SurveySummary[]> {
      return [...surveys.values()].map((s) => ({
        id: s.id,
        title: textOf(s.title, s.defaultLocale, s.defaultLocale),
        responseCount: responses.get(s.id)?.length ?? 0,
      }));
    },
    async checkQuotas(surveyId, answers, hidden) {
      const survey = surveys.get(surveyId);
      return survey ? fullQuotas(survey, answers, responses.get(surveyId) ?? [], hidden ? { hidden } : {}) : [];
    },
    async saveProgress(surveyId, draft) {
      const token = draft.token && drafts.has(`${surveyId}/${draft.token}`) ? draft.token : newId();
      drafts.set(`${surveyId}/${token}`, structuredClone({ ...draft, token }));
      return { token };
    },
    async loadProgress(surveyId, token) {
      const d = drafts.get(`${surveyId}/${token}`);
      return d ? structuredClone(d) : null;
    },
    async saveResponse(surveyId: string, input: ResponseInput, options?: { resumeToken?: string }) {
      if (options?.resumeToken) drafts.delete(`${surveyId}/${options.resumeToken}`);
      const response: SurveyResponse = {
        ...structuredClone(input),
        id: newId(),
        surveyId,
        createdAt: new Date().toISOString(),
      };
      const list = responses.get(surveyId) ?? [];
      list.push(response);
      responses.set(surveyId, list);
      return structuredClone(response);
    },
    async listResponses(surveyId) {
      return structuredClone(responses.get(surveyId) ?? []);
    },
    async listLibrary() {
      return structuredClone([...library.values()]);
    },
    async saveLibraryItem({ name, element }) {
      const item: LibraryItem = { id: newId(), name, element: structuredClone(element), createdAt: new Date().toISOString() };
      library.set(item.id, item);
      return structuredClone(item);
    },
    async deleteLibraryItem(id) {
      library.delete(id);
    },
    // Files live inside the answer as data URLs.
    uploadFile: (_surveyId, _questionId, file) => fileToDataUrl(file),
  };
}
