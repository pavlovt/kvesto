// The apps are client-only and read browser globals when their modules load; the smoke test runs in Node.
Object.assign(globalThis, {
  EventSource: class {},
  location: { search: "", href: "http://localhost/", origin: "http://localhost" },
});
