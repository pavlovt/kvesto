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
  store: repository.payments, // durable, in the server's database: see below
});

const api = createApp({ repository, questionTypes: [paymentQuestionType()], verifyAnswers: payments.verifier });
const root = new Hono();
root.route("/api/kvesto", api);
root.all("/api/payments/*", (c) => payments.handle(c.req.raw)); // checkout, status/:id and webhook
```

Point a Stripe webhook endpoint at `/api/payments/webhook` and send it `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`,
`charge.refunded` and `charge.dispute.created`.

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
  A payment pays for one response: it is used up only when the whole response is accepted and about to be stored,
  atomically and only while it is still paid, and given back if the response can't be stored after all (a quota or
  the survey filled up, a database error).
- With `settings.allowEdit`, an edit of a completed response keeps the payment each question already has: when a
  question sends the same payment as before, it isn't checked or used up again, and isn't given back if the edit can't be
  stored. Any other payment in the edit is checked as usual, also one moved from, or copied from, another question.
- Partial responses are not checked (they hold whatever the browser sent); a completed one always is.
- A refund (also a partial one) or a dispute makes the payment `refunded`: Stripe names only the payment intent there,
  so the payment intent is kept with the payment when it is confirmed. A refunded payment can't pay for a response any
  more. **A response already stored with it is not changed**: nothing is taken out of the results, and nothing tells
  you. To find such responses, look their answer (the checkout id) up in the store: `status` is `refunded`, and
  `paymentIntent` is what Stripe's dashboard shows. A refund of a payment confirmed by an older version, which
  did not keep the payment intent, is not seen.

## Stores and providers

`PaymentStore` keeps the payments. `memoryPaymentStore()` is the default and forgets everything on restart (it warns
once when `NODE_ENV=production`), so use a durable store before taking real payments. The repository of
`@kvesto/server` has one, `repository.payments`, on all three databases. Your own needs `create`, `get`,
`setStatus` (which keeps the payment intent it is given), an atomic `claim` that takes only a `paid`, unclaimed
payment, and `release`, which gives a claimed one back. Without `release` a payment claimed by a response that then
fails to be stored stays used; without `getByPaymentIntent` a refund or a dispute is not seen.

A `PaymentProvider` has `createCheckout` and `readWebhook` (verify the signature, then say which checkout, by its
`id` or by the `paymentIntent` kept with it, is `paid`, `failed`, `expired` or `refunded`), so another provider is
about forty lines.

Rate limit `POST …/checkout`: anyone can ask for one.
