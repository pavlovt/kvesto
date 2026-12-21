# @kvesto/intercept

In-app survey targeting for [Kvesto](https://github.com/pavlovt/kvesto): show a survey when your app fires an event, a
URL matches or the user is in a segment, with sampling, frequency caps, "don't show again" and a waiting period across
all surveys.

```sh
npm install @kvesto/intercept @kvesto/core
```

```ts
import { createIntercept } from "@kvesto/intercept";
import "@kvesto/core/styles.css";

const intercept = createIntercept({
  surveys: [nps], // surveys with `settings.targeting`
  user: currentUser.id, // without one, the browser gets an id of its own
  segments: ["pro"],
  globalWaitDays: 14, // at most one survey every 14 days, unless a survey sets `overrideGlobalWait`
  surveyOptions: (survey) => ({ storage: httpStorage({ baseUrl: "https://surveys.example.com" }) }),
});

intercept.track("checkout-complete"); // an event
intercept.page(); // the URL (defaults to location.href); call it when the route changes
intercept.identify(user.id, ["pro"]); // the user or their segments changed
intercept.forget(); // erase what is stored for this user (shown surveys, last-shown times, the browser's own id)
```

The rules live in the survey:

```json
{ "settings": { "targeting": {
  "triggers": [{ "type": "event", "name": "checkout-complete" }, { "type": "url", "match": "/pricing*" }, { "type": "segment", "name": "pro" }],
  "sample": 0.2, "maxShows": 2, "everyDays": 30, "waitDays": 3, "delaySeconds": 5, "allowNeverAgain": true
} } }
```

- A survey is shown when **any** trigger matches. `*` in a URL stands for any text; a pattern is tried against the whole
  URL and against its path, query and hash.
- `sample` (0 to 1) picks the same users every time. `maxShows`, `everyDays` and `waitDays` are counted per user in
  `localStorage` (`kvesto-intercept:<user>`), so they hold across page loads. A finished survey is never shown to that
  user again. One survey shows at a time.
- The default view is a modal `<dialog>` (`kv-intercept`, with `kv-intercept-close` and `kv-intercept-never` buttons).
  Pass `show` to use your own.
- To keep the rules on the server, pass `remote: { baseUrl, surveyIds }`: the server's `POST /targeting` says which of
  those surveys match and are open, and the survey is loaded when it is to be shown. If the server can't be reached,
  nothing is shown; the host app is never broken.

Limits: the history is on the device (clearing it, or another browser, starts over), and shows are not stored on the
server. `frequency` of a server-evaluated survey is still checked in the browser.

MIT licensed.
