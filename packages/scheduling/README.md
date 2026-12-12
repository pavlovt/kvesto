# @kvesto/scheduling

A booking question for [Kvesto](https://github.com/pavlovt/kvesto): it embeds a booking widget (Calendly is built in)
and stores the booking's id as the answer. The server checks the booking with the provider before it accepts a completed
response, and lets one booking belong to one response.

```sh
npm install @kvesto/scheduling @kvesto/core
```

```json
{ "id": "slot", "type": "x-booking", "title": "Pick a time", "url": "https://calendly.com/you/30min", "required": true }
```

```ts
// Browser
import { registerQuestionType } from "@kvesto/core";
import { bookingQuestionType, calendly } from "@kvesto/scheduling";
registerQuestionType(bookingQuestionType({ provider: calendly() }));

// Server
import { bookingVerifier } from "@kvesto/scheduling";
const provider = calendly({ token: process.env.CALENDLY_TOKEN, eventTypes: ["https://api.calendly.com/event_types/…"] });
createApp({ repository, questionTypes: [bookingQuestionType({ provider })], verifyAnswers: bookingVerifier({ provider, store }) });
```

- The widget's `url` must be https on the provider's own site, so a survey can't embed another page.
- The browser takes a booking from the widget's message only when it comes from the provider's origin and from this
  question's own frame. That is a convenience, not proof: anyone can send an answer by hand.
- **The server's check is the proof.** With a Calendly `token` the server reads the scheduled event and refuses one that
  is missing or cancelled (and, with `eventTypes`, one of another event type). Without a token a made-up id passes,
  and only reuse is stopped.
- A booking is used up when the whole response is accepted. `memoryBookingStore()` forgets on restart: use a durable
  `BookingStore` (an atomic `claim(surveyId, bookingId)`) in production.
- Another provider is a `BookingProvider`: its hosts, the widget's origin, `embedUrl`, `read` for the widget's message
  and, for the server, `verify`.

To use payments and bookings together, pass both: `verifyAnswers: [payments.verifier, bookingVerifier(…)]`. Nothing is
used up unless every verifier accepts the response.
