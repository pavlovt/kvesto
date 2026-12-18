import "./editor.css";
export { default as SurveyEditor, type SurveyEditorProps } from "./SurveyEditor.svelte";
export { default as SurveyPreview } from "./SurveyPreview.svelte";
export { mountEditor, type MountedEditor } from "./mount.js";
export { starterSurvey } from "./starter.js";
export {
  SurveyDocument,
  createDocument,
  uniqueId,
  usedIds,
  type Container,
  type DocumentListener,
  type DocumentState,
  type EditListener,
  type ElementPosition,
  type RunOptions,
} from "./doc/document.js";
export { en as editorLabels, type EditorLabels } from "./locales/en.js";
export { type Translate } from "./labels.js";
export { qrMatrix, qrSvg } from "./qr.js";
export { PALETTE, QUESTION_TYPES, newElement, palette, type PaletteKind } from "./doc/factory.js";
export { canDropInto, describeTarget, dropTargets, type DropTarget } from "./doc/positions.js";
export { conditionSources, describeCondition, operatorsFor, type ConditionOwner, type ConditionSource } from "./doc/conditions.js";
export type { ApproverCandidate } from "./doc/people.js";
export { generateInto, readGenerated, type GenerateFn, type GenerateRequest, type GenerateResult } from "./doc/generate.js";
export { collaborate, type CollaborateOptions, type LiveStatus } from "./doc/collab.js";
