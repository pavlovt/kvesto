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
createApp({ repository, questionTypes: [bookingQuestionType({ provider })], verifyAnswers: bookingVerifier({ provider, store: repository.bookings }) });
```

- The widget's `url` must be https on the provider's own site, so a survey can't embed another page.
- The browser takes a booking from the widget's message only when it comes from this question's own frame and from
  that frame's origin (`team.calendly.com` for a widget there). That is a convenience, not proof: anyone can send an
  answer by hand.
- **The server's check is the proof.** With a Calendly `token` the server reads the scheduled event and refuses one that
  is missing, cancelled or already over (Calendly keeps a past meeting `active`, so its `end_time` decides), and, with
  `eventTypes`, one of another event type. A question that names its event type, `"eventType":
  "https://api.calendly.com/event_types/…"` (the one behind its `url`), takes only a booking of that type, so a cheaper
  or older booking of the same account can't answer it. Without a token the server refuses every booking.
- **Unsafe:** `calendly({ trustUnverifiedBookings: true })` without a token accepts any well-formed booking id
  unchecked, so a made-up one passes and only reuse is stopped. Use it only in development or where a fake booking
  does no harm.
- A booking is used up when the whole response is accepted and about to be stored, and given back if it can't be
  stored after all. It answers one response of one survey: once used, no other survey takes it either. `memoryBookingStore()` forgets on restart (and warns once when `NODE_ENV=production`): in
  production use a durable `BookingStore`, such as `repository.bookings` of `@kvesto/server`, or your own (an atomic
  `claim(surveyId, bookingId)` that is true once per booking, whatever the survey, and `release(surveyId, bookingId)`
  to give one back to the survey that took it).
- With `settings.allowEdit`, an edit of a completed response keeps the booking each question already has: when a
  question sends the same booking as before, it isn't checked or used up again, and isn't given back if the edit can't be
  stored. Any other booking in the edit is checked as usual, also one moved from, or copied from, another question.
- Another provider is a `BookingProvider`: its hosts, `embedUrl` (which must stay https on those hosts), `read` for the widget's message
  and, for the server, `verify`.

To use payments and bookings together, pass both: `verifyAnswers: [payments.verifier, bookingVerifier(…)]`. Nothing is
used up unless every verifier accepts the response and it is stored.
