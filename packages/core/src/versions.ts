/**
 * Survey versions (M63): publishing freezes the draft as the next version, which is what respondents see. The editor
 * lists them, compares one with the draft and goes back to it. A storage that keeps versions has these methods
 * (`httpStorage` does, against the server's `/versions` routes).
 */
import type { Survey } from "@kvesto/schema";

export interface SurveyVersionInfo {
  version: number;
  createdAt: string;
  note?: string;
}

export interface VersionStorage {
  /** Freeze the saved draft as the next version, with an optional note. */
  publishSurvey(surveyId: string, note?: string): Promise<SurveyVersionInfo>;
  /** The published versions, newest first. */
  listVersions(surveyId: string): Promise<SurveyVersionInfo[]>;
  /** One version, as it was published. */
  loadVersion(surveyId: string, version: number): Promise<Survey>;
  /** Copy a version into the draft and publish it as a new version, so history is never rewritten. */
  rollbackVersion(surveyId: string, version: number): Promise<SurveyVersionInfo>;
}
