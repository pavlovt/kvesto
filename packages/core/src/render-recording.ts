import type { AnswerValue, FileAnswer, RecordingQuestion } from "@kvesto/schema";
import { isFileUrl } from "./files.js";
import type { Labels } from "./i18n.js";
import type { SurveyState } from "./model.js";

/** The browser APIs a recording question uses. Default `navigator.mediaDevices.getUserMedia` and the global `MediaRecorder`. */
export interface RecorderHooks {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  MediaRecorder: { new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorder; isTypeSupported?(type: string): boolean };
}

export interface RecordingContext {
  doc: Document;
  labels: Labels;
  recorder?: RecorderHooks;
  /** Checks the file against the question's rules and uploads it (`model.addFiles`). */
  addFile(file: File): Promise<boolean>;
  /** Whether this answer is being uploaded. */
  uploading(state: SurveyState): boolean;
}

interface Bound {
  get(state: SurveyState): AnswerValue | undefined;
  set(value: AnswerValue | undefined): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string> = {}, text?: string) => {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};

/** Seconds as `m:ss`. */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** Formats a browser may record in, best first. */
const FORMATS = {
  audio: ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"],
  video: ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"],
};

const extension = (type: string) => (/mp4/.test(type) ? "mp4" : /ogg/.test(type) ? "ogg" : /wav/.test(type) ? "wav" : /mpeg/.test(type) ? "mp3" : "webm");

function browserHooks(): RecorderHooks | undefined {
  const g = globalThis as { MediaRecorder?: RecorderHooks["MediaRecorder"]; navigator?: Navigator };
  const devices = g.navigator?.mediaDevices;
  if (!g.MediaRecorder || !devices?.getUserMedia) return undefined;
  return { MediaRecorder: g.MediaRecorder, getUserMedia: (c) => devices.getUserMedia(c) };
}

/**
 * A recording question (M54): record from the microphone (or camera) with a visible timer, stop by hand or at
 * `maxDuration`, play it back, record again or delete it. The recording goes through `addFile`, so the question's
 * size and type rules and the storage's upload apply. Where the browser can't record, a file can be chosen instead.
 */
export function renderRecording(ctx: RecordingContext, q: RecordingQuestion, qid: string, wrap: HTMLElement, b: Bound): (state: SurveyState) => void {
  const { doc, labels } = ctx;
  const media = q.media ?? "audio";
  const max = q.maxDuration ?? 120;
  const hooks = ctx.recorder ?? browserHooks();

  const box = el(doc, "div", { class: `kv-recording kv-recording--${media}` });
  const start = el(doc, "button", { type: "button", id: qid, class: "kv-recording-start", "aria-describedby": `${qid}-status` });
  const stop = el(doc, "button", { type: "button", class: "kv-recording-stop" }, labels.stopRecording);
  const remove = el(doc, "button", { type: "button", class: "kv-recording-delete" }, labels.deleteRecording);
  const status = el(doc, "p", { class: "kv-recording-status", id: `${qid}-status`, role: "status" });
  // The running timer is visible but outside the live region: a screen reader would otherwise read it every 250 ms.
  const timerText = el(doc, "p", { class: "kv-recording-timer" });
  const live = el(doc, "video", { class: "kv-recording-live", muted: "", playsinline: "", autoplay: "" });
  const player = el(doc, media, { class: "kv-recording-player", controls: "", preload: "metadata" });
  const chooser = el(doc, "input", { type: "file", accept: `${media}/*`, class: "kv-recording-file" });
  const choose = el(doc, "label", { class: "kv-recording-choose" }, labels.chooseRecording);
  choose.append(chooser);
  stop.hidden = true;
  remove.hidden = true;
  live.hidden = true;
  (live as HTMLVideoElement).muted = true;
  player.hidden = true;

  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let startedAt = 0;
  /** Waiting for the permission prompt: there is no recorder yet, but a second press must not ask for another stream. */
  let starting = false;
  let message = hooks ? "" : labels.recordingUnsupported;
  let shownUrl = "";

  const elapsed = () => Math.min(max, (Date.now() - startedAt) / 1000);
  const tick = () => {
    // The page changed or the form went away: don't leave the microphone on.
    if (!box.isConnected) return finish();
    timerText.textContent = labels.recordingNow.replace("{time}", clock(elapsed())).replace("{max}", clock(max));
    if (elapsed() >= max) finish();
  };

  const release = () => {
    clearInterval(timer);
    timer = undefined;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    if (!live.hidden) (live as HTMLVideoElement).srcObject = null;
    live.hidden = true;
    timerText.textContent = "";
  };

  function finish() {
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }

  /** Recording could not start: let the microphone go and say why. */
  function failed(e: unknown) {
    release();
    message = labels.recordingFailed.replace("{error}", e instanceof Error ? e.message : String(e));
    paint();
  }

  async function record() {
    if (!hooks || recorder || starting) return;
    message = "";
    starting = true;
    try {
      stream = await hooks.getUserMedia(media === "video" ? { audio: true, video: true } : { audio: true });
    } catch (e) {
      message = labels.recordingFailed.replace("{error}", e instanceof Error ? e.message : String(e));
      paint();
      return;
    } finally {
      starting = false;
    }
    // The page changed or the form was destroyed while the prompt was open: let the microphone go, record nothing.
    if (!box.isConnected) return release();
    const mimeType = FORMATS[media].find((t) => hooks.MediaRecorder.isTypeSupported?.(t));
    // About 1 Mbit/s for video, so two minutes stay far under the default 50 MB.
    const options: MediaRecorderOptions = { ...(mimeType ? { mimeType } : {}), ...(media === "video" ? { videoBitsPerSecond: 1_000_000 } : {}) };
    let rec: MediaRecorder;
    try {
      rec = new hooks.MediaRecorder(stream, options);
    } catch (e) {
      return failed(e);
    }
    const chunks: Blob[] = [];
    rec.addEventListener("dataavailable", (e) => {
      if (e.data && e.data.size) chunks.push(e.data);
    });
    rec.addEventListener("stop", () => {
      const seconds = Math.round(elapsed());
      release();
      recorder = null;
      const type = (rec.mimeType || mimeType || `${media}/webm`).split(";")[0]!;
      const file = new File(chunks, `recording-${clock(seconds).replace(":", "m")}s.${extension(type)}`, { type });
      message = "";
      paint();
      void ctx.addFile(file).then((ok) => {
        message = ok ? labels.recorded : "";
        paint();
      });
    });
    if (media === "video") {
      try {
        (live as HTMLVideoElement).srcObject = stream;
        live.hidden = false;
      } catch {
        // The preview is only a help: record without it.
      }
    }
    recorder = rec;
    startedAt = Date.now();
    // Chunks every second, so a recording stopped by the time limit loses at most the last one.
    try {
      rec.start(1000);
    } catch (e) {
      recorder = null;
      return failed(e);
    }
    timer = setInterval(tick, 250);
    tick();
    // Announced once, at the start; the timer is not.
    status.textContent = timerText.textContent;
    paint();
  }

  start.addEventListener("click", () => void record());
  stop.addEventListener("click", finish);
  remove.addEventListener("click", () => {
    message = "";
    b.set(undefined);
  });
  chooser.addEventListener("change", () => {
    const file = chooser.files?.[0];
    chooser.value = "";
    if (file) void ctx.addFile(file);
  });

  wrap.append(box);
  box.append(live, el(doc, "div", { class: "kv-recording-actions" }), player, timerText, status, choose);
  box.querySelector(".kv-recording-actions")!.append(start, stop, remove);

  let last: SurveyState | null = null;
  function paint(s: SurveyState | null = last) {
    const value = s ? b.get(s) : undefined;
    const file = Array.isArray(value) ? (value[0] as FileAnswer | undefined) : undefined;
    const recording = recorder !== null;
    start.textContent = file ? labels.recordAgain : media === "video" ? labels.recordVideo : labels.recordAudio;
    start.hidden = recording;
    (start as HTMLButtonElement).disabled = !hooks || (s ? ctx.uploading(s) : false);
    stop.hidden = !recording;
    remove.hidden = recording || !file;
    choose.hidden = recording;
    const url = file && typeof file.url === "string" && isFileUrl(file.url) ? file.url : "";
    if (url !== shownUrl) {
      shownUrl = url;
      if (url) player.setAttribute("src", url);
      else player.removeAttribute("src");
    }
    player.hidden = recording || !url;
    if (!recording) status.textContent = s && ctx.uploading(s) ? labels.uploading : message;
  }

  return (s: SurveyState) => {
    last = s;
    paint(s);
  };
}
