// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RECORDING_MAX_SIZE,
  SurveySchema,
  createSurvey,
  memoryStorage,
  migrateSurvey,
  recordingFileRules,
  renderSurvey,
  validateAnswers,
  type RecorderHooks,
  type RecordingQuestion,
} from "../src/index.js";

const surveyWith = (question: Record<string, unknown>) =>
  migrateSurvey({ schemaVersion: 1, id: "rec", title: "Rec", pages: [{ id: "p1", elements: [{ id: "voice", type: "recording", title: "Tell us", ...question }] }] });

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A stand-in for the browser's MediaRecorder: `stop()` hands out one chunk of `bytes` bytes. */
class FakeRecorder extends EventTarget {
  static instances: FakeRecorder[] = [];
  static supported = ["audio/webm;codecs=opus", "video/webm"];
  static isTypeSupported = (type: string) => FakeRecorder.supported.includes(type);
  static bytes = 2048;
  state: RecordingState = "inactive";
  mimeType: string;
  timeslice?: number;
  constructor(public stream: MediaStream, public options: MediaRecorderOptions = {}) {
    super();
    this.mimeType = options.mimeType ?? "";
    FakeRecorder.instances.push(this);
  }
  start(timeslice?: number) {
    this.state = "recording";
    this.timeslice = timeslice;
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    const data = Object.assign(new Event("dataavailable"), { data: new Blob([new Uint8Array(FakeRecorder.bytes)], { type: this.mimeType }) });
    this.dispatchEvent(data);
    this.dispatchEvent(new Event("stop"));
  }
}

function setup(question: Record<string, unknown> = {}, hooks: Partial<RecorderHooks> = {}) {
  FakeRecorder.instances = [];
  FakeRecorder.bytes = 2048;
  const track = { stop: vi.fn() };
  // happy-dom only takes a real MediaStream as a video's srcObject, so the fake one passes for it.
  const stream = Object.assign(Object.create(globalThis.MediaStream?.prototype ?? Object.prototype), { getTracks: () => [track] }) as MediaStream;
  const getUserMedia = vi.fn(async (_: MediaStreamConstraints) => stream);
  const recorder: RecorderHooks = { getUserMedia, MediaRecorder: FakeRecorder as unknown as RecorderHooks["MediaRecorder"], ...hooks };
  let n = 0;
  const uploadFile = vi.fn(async (_s: string, _q: string, f: File) => ({ name: f.name, type: f.type, size: f.size, url: `https://files/r${++n}` }));
  const survey = surveyWith(question);
  const model = createSurvey({ survey, storage: { ...memoryStorage(), uploadFile } });
  const target = document.createElement("div");
  document.body.append(target);
  renderSurvey(target, model, { recorder });
  const $ = <T extends Element = HTMLElement>(s: string) => target.querySelector<T>(s)!;
  return { model, target, track, getUserMedia, uploadFile, $, survey };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("recording question: schema and rules", () => {
  it("defaults to two minutes of audio and is checked like a single upload of that media", () => {
    const survey = surveyWith({});
    const q = survey.pages[0]!.elements[0] as RecordingQuestion;
    expect(q).toMatchObject({ media: "audio", maxDuration: 120 });
    expect(recordingFileRules(q)).toMatchObject({ accept: ["audio/*"], maxFiles: 1, maxSize: DEFAULT_RECORDING_MAX_SIZE.audio });
    expect(recordingFileRules({ ...q, media: "video" })).toMatchObject({ accept: ["video/*"], maxSize: DEFAULT_RECORDING_MAX_SIZE.video });
    const raw = (question: Record<string, unknown>) => ({ schemaVersion: 1, id: "r", title: "R", pages: [{ id: "p", elements: [{ id: "v", type: "recording", title: "V", ...question }] }] });
    expect(SurveySchema.safeParse(raw({ media: "video", maxDuration: 30 })).success).toBe(true);
    expect(SurveySchema.safeParse(raw({ media: "screen" })).success).toBe(false);
    expect(SurveySchema.safeParse(raw({ maxDuration: 0 })).success).toBe(false);
  });

  it("validates answers: one file, of the media's type, within the size", () => {
    const survey = surveyWith({ required: true, maxSize: 1000 });
    const file = (type: string, size = 10) => ({ name: "r", type, size, url: "https://x/r" });
    expect(validateAnswers(survey, { voice: [file("audio/webm")] }).issues).toEqual([]);
    expect(validateAnswers(survey, { voice: [file("video/webm")] }).issues[0]!.message).toContain("not an accepted file type");
    expect(validateAnswers(survey, { voice: [file("audio/webm", 5000)] }).issues[0]!.message).toContain("larger than");
    expect(validateAnswers(survey, { voice: [file("audio/webm"), file("audio/ogg")] }).issues).toHaveLength(1);
    expect(validateAnswers(survey, {}).issues[0]!.message).toBe("This question is required.");
  });
});

describe("recording question: the recorder", () => {
  it("records audio, uploads it, plays it back, records again and deletes", async () => {
    const { model, $, getUserMedia, uploadFile, track } = setup();
    expect($(".kv-recording-start").textContent).toBe("Record");
    expect($(".kv-recording-stop").hidden).toBe(true);

    $(".kv-recording-start").click();
    await flush();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    const rec = FakeRecorder.instances[0]!;
    expect(rec.options).toEqual({ mimeType: "audio/webm;codecs=opus" });
    expect(rec.timeslice).toBe(1000);
    expect($(".kv-recording-status").textContent).toBe("Recording… 0:00 of 2:00");
    expect($(".kv-recording-start").hidden).toBe(true);
    expect($(".kv-recording-stop").hidden).toBe(false);

    $(".kv-recording-stop").click();
    await flush();
    expect(track.stop).toHaveBeenCalled();
    expect(uploadFile).toHaveBeenCalledOnce();
    const sent = uploadFile.mock.calls[0]![2];
    expect([sent.type, sent.size, sent.name]).toEqual(["audio/webm", 2048, "recording-0m00s.webm"]);
    expect(model.getValue("voice")).toEqual([{ name: "recording-0m00s.webm", type: "audio/webm", size: 2048, url: "https://files/r1" }]);
    expect($(".kv-recording-status").textContent).toBe("Recorded.");
    const player = $<HTMLAudioElement>("audio.kv-recording-player");
    expect([player.hidden, player.getAttribute("src")]).toEqual([false, "https://files/r1"]);
    expect($(".kv-recording-start").textContent).toBe("Record again");

    // Recording again replaces the answer.
    $(".kv-recording-start").click();
    await flush();
    $(".kv-recording-stop").click();
    await flush();
    expect(model.getValue("voice")).toEqual([expect.objectContaining({ url: "https://files/r2" })]);

    $(".kv-recording-delete").click();
    expect(model.getValue("voice")).toBeUndefined();
    expect($(".kv-recording-player").hidden).toBe(true);
    expect($(".kv-recording-start").textContent).toBe("Record");
  });

  it("asks for one stream when Record is pressed again while the permission prompt is open", async () => {
    const { $, getUserMedia, track } = setup();
    $(".kv-recording-start").click();
    $(".kv-recording-start").click();
    await flush();
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(FakeRecorder.instances).toHaveLength(1);
    $(".kv-recording-stop").click();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it.each(["audio", "video"])("lets the %s device go when the form is removed while the permission prompt is open", async (media) => {
    const { $, target, track, uploadFile } = setup({ media });
    $(".kv-recording-start").click();
    target.remove();
    await flush();
    expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.instances).toHaveLength(0);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it("stops by itself at the time limit", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { model, $, uploadFile } = setup({ maxDuration: 3 });
    $(".kv-recording-start").click();
    await flush();
    vi.advanceTimersByTime(1500);
    expect($(".kv-recording-timer").textContent).toBe("Recording… 0:01 of 0:03");
    // The live region is announced once at the start, not on every tick.
    expect($(".kv-recording-status").textContent).toBe("Recording… 0:00 of 0:03");
    vi.advanceTimersByTime(1600);
    await flush();
    expect(FakeRecorder.instances[0]!.state).toBe("inactive");
    expect(uploadFile).toHaveBeenCalledOnce();
    expect(uploadFile.mock.calls[0]![2].name).toBe("recording-0m03s.webm");
    expect(model.getValue("voice")).toHaveLength(1);
  });

  it("refuses a recording over the size limit without uploading it", async () => {
    const { model, $, uploadFile } = setup({ maxSize: 1000 });
    FakeRecorder.bytes = 5000;
    $(".kv-recording-start").click();
    await flush();
    $(".kv-recording-stop").click();
    await flush();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(model.getValue("voice")).toBeUndefined();
    expect(model.snapshot.errors.voice).toMatch(/larger than/);
    expect($(".kv-recording-status").textContent).toBe("");
  });

  it("records video with a live preview and a lower bit rate", async () => {
    const { $, getUserMedia, uploadFile } = setup({ media: "video" });
    expect($(".kv-recording-start").textContent).toBe("Record video");
    $(".kv-recording-start").click();
    await flush();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: true });
    expect(FakeRecorder.instances[0]!.options).toEqual({ mimeType: "video/webm", videoBitsPerSecond: 1_000_000 });
    const live = $<HTMLVideoElement>(".kv-recording-live");
    expect(live.hidden).toBe(false);
    expect(live.muted).toBe(true);
    $(".kv-recording-stop").click();
    await flush();
    expect(live.hidden).toBe(true);
    expect(uploadFile.mock.calls[0]![2].type).toBe("video/webm");
    expect($("video.kv-recording-player").getAttribute("src")).toBe("https://files/r1");
  });

  it("says why when the microphone is refused", async () => {
    const { $, getUserMedia } = setup({}, {
      getUserMedia: vi.fn(async () => {
        throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
      }),
    });
    $(".kv-recording-start").click();
    await flush();
    expect(getUserMedia).not.toHaveBeenCalled(); // the override was used
    expect(FakeRecorder.instances).toHaveLength(0);
    expect($(".kv-recording-status").textContent).toBe("Recording isn't possible: Permission denied");
    expect($(".kv-recording-start").hidden).toBe(false);
  });

  it("stops the microphone when the question is no longer on the page", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { $, track, target } = setup();
    $(".kv-recording-start").click();
    await flush();
    target.remove();
    vi.advanceTimersByTime(300);
    expect(FakeRecorder.instances[0]!.state).toBe("inactive");
    expect(track.stop).toHaveBeenCalled();
  });

  it("offers a file instead where the browser can't record", async () => {
    const g = globalThis as { MediaRecorder?: unknown };
    const saved = g.MediaRecorder;
    delete g.MediaRecorder;
    try {
      const survey = surveyWith({});
      const uploadFile = vi.fn(async (_s: string, _q: string, f: File) => ({ name: f.name, type: f.type, size: f.size, url: "https://files/x" }));
      const model = createSurvey({ survey, storage: { ...memoryStorage(), uploadFile } });
      const target = document.createElement("div");
      renderSurvey(target, model);
      expect(target.querySelector<HTMLButtonElement>(".kv-recording-start")!.disabled).toBe(true);
      expect(target.querySelector(".kv-recording-status")!.textContent).toBe("This browser can't record here. Choose a file instead.");
      const input = target.querySelector<HTMLInputElement>(".kv-recording-file")!;
      expect(input.accept).toBe("audio/*");
      Object.defineProperty(input, "files", { value: [new File([new Uint8Array(10)], "memo.m4a", { type: "audio/mp4" })], configurable: true });
      input.dispatchEvent(new Event("change"));
      await flush();
      expect(uploadFile).toHaveBeenCalledOnce();
      expect(model.getValue("voice")).toEqual([expect.objectContaining({ name: "memo.m4a", type: "audio/mp4" })]);
    } finally {
      if (saved) g.MediaRecorder = saved;
    }
  });
});

describe("recording that cannot start", () => {
  it.each(["constructor", "start"])("lets the microphone go when the recorder's %s throws", async (at) => {
    const track = { stop: vi.fn() };
    class Broken extends FakeRecorder {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) {
        super(stream, options);
        if (at === "constructor") throw new Error("no encoder");
      }
      override start() {
        throw new Error("no encoder");
      }
    }
    const hooks = { getUserMedia: async () => ({ getTracks: () => [track] }) as unknown as MediaStream, MediaRecorder: Broken as unknown as typeof MediaRecorder };
    const target = document.createElement("div");
    document.body.append(target);
    renderSurvey(target, createSurvey({ survey: surveyWith({}), storage: memoryStorage() }), { recorder: hooks });
    target.querySelector<HTMLButtonElement>(".kv-recording-start")!.click();
    await flush();
    expect(track.stop).toHaveBeenCalled();
    expect(target.querySelector(".kv-recording-status")!.textContent).toContain("no encoder");
  });
});
