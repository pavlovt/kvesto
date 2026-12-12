# @kvesto/payments

A payment question for [Kvesto](https://github.com/pavlovt/kvesto). The respondent pays on the provider's hosted
checkout; the answer is the checkout's id, and **it only counts once the provider's signed webhook says it is paid**.
The server makes the checkout (the amount comes from the survey, never from the browser) and refuses a completed
response whose payment it has not seen confirmed, so a forged "paid" answer is turned away.

```sh
npm install @kvesto/payments @kvesto/core
```

```json
{ "id": "fee", "type": "x-payment", "title": "Registration fee", "amount": 1500, "currency": "eur", "description": "Ticket", "required": true }
```

`amount` is in the currency's smallest unit (cents). Set it up once on the server:

```ts
import { Hono } from "hono";
import { createApp } from "@kvesto/server";
import { createPayments, paymentQuestionType, stripe } from "@kvesto/payments";

const payments = createPayments({
  provider: stripe({ secretKey, webhookSecret, successUrl: "https://example.com/thanks", cancelUrl: "https://example.com/survey" }),
  loadSurvey: (id) => repository.loadSurvey(id),
  store, // a durable PaymentStore: see below
});

const api = createApp({ repository, questionTypes: [paymentQuestionType()], verifyAnswers: payments.verifier });
const root = new Hono();
root.route("/api/kvesto", api);
root.all("/api/payments/*", (c) => payments.handle(c.req.raw)); // checkout, status/:id and webhook
```

Point a Stripe webhook endpoint at `/api/payments/webhook` and send it `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired`.

In the browser:

```ts
import { registerQuestionType } from "@kvesto/core";
import { paymentQuestionType, paymentsClient } from "@kvesto/payments";

registerQuestionType(paymentQuestionType({ client: paymentsClient({ baseUrl: "/api/payments", surveyId: "registration" }) }));
```

The question opens the checkout in a new window and asks the server every two seconds whether it is paid. The answer
is set only when it is, so a required payment blocks the next page until then.

## What the server checks

- The checkout is created from the survey's `amount` and `currency`. What the browser sends is only the survey and
  question ids.
- A webhook must carry a valid signature (HMAC-SHA256 over the raw body, five minutes of tolerance). A paid event whose
  amount or currency differs from what was asked for is ignored, as are events for checkouts this server didn't make.
- A completed response is refused unless its payment is for that question, for that price, paid and not used before.
  A payment pays for one response: it is used up only when the whole response is accepted, atomically.
- Partial responses are not checked (they hold whatever the browser sent); a completed one always is.

## Stores and providers

`PaymentStore` keeps the payments. `memoryPaymentStore()` is the default and forgets everything on restart, so use a
durable store (a table with `create`, `get`, `setStatus` and an atomic `claim`) before taking real payments.

A `PaymentProvider` has `createCheckout` and `readWebhook` (verify the signature, then say which checkout is
`paid`, `failed`, `expired` or `refunded`), so another provider is about forty lines. Stripe refunds are not read yet.

Rate limit `POST …/checkout`: anyone can ask for one.
