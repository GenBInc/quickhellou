# reCAPTCHA

Google reCAPTCHA v3 keeps bots away from the public forms. It never asks
people to click pictures: Google scores each submission from 0 (a bot) to
1 (a person), and the server refuses scores below `RECAPTCHA_MIN_SCORE`.

## Setting it up

1. In the [reCAPTCHA admin console](https://www.google.com/recaptcha/admin),
   create a **v3** key. Under domains, list every domain whose pages show a
   protected form, for example `qhellou.com` and `console.qhellou.com`. The
   widget runs in an iframe on the console's domain, so customers' sites
   don't need to be listed.
2. Put the keys in `prod.env`:

   | Variable | Value |
   |---|---|
   | `RECAPTCHA_SITE_KEY` | the site key (public: it is in the pages) |
   | `RECAPTCHA_SECRET_KEY` | the secret key |
   | `RECAPTCHA_MIN_SCORE` | optional, default `0.5` |

3. Deploy. The compose files pass the keys to both apps, and `deploy.sh`
   ends with a check of the keys (`scripts/check-recaptcha.sh`, below).

The key must be **Score based (v3)**. A v2 ("I'm not a robot") key can't be
converted, and with one every protected form refuses everybody. The site and
the secret key must come from the same entry in Google's console.

Without both keys reCAPTCHA is off: nothing loads from Google and every form
works as before. Development and the tests run that way.

## What it protects

| App | Form | Action |
|---|---|---|
| Console | sign up, log in, forgot password | `signup`, `login`, `forgot_password` |
| Widget | booking, "Video call now", the older contact forms | `booking`, `live_call`, `video_chat`, `schedule` |
| Video chat | "Send invitation" in a call, the scheduler | `invitation`, `schedule` |

Each form sends a token made for its action. The server checks with Google
that the token is valid, was made for this action, and scores at least
`RECAPTCHA_MIN_SCORE`. Otherwise the form is refused with "We could not
confirm that you are not a robot. Please try again." The fields are kept.

Google's script loads once someone starts filling in a form, not with the
page, so visitors who never use a form send nothing to Google.

If Google can't be reached, the form goes through and the event is logged
(`recaptcha: Google not reachable`): an outage there must not lock people
out. A browser that blocks Google's script sends no token and is refused.

## Code

| Part | Console | Video chat |
|---|---|---|
| Server check | `console/pyserver/common/recaptcha.py` | `videochat/pyserver/qhv2/recaptcha.py` |
| Browser | `console/client/src/js/com/quickhellou/base/Recaptcha.js` | `videochat/client/src/ts/com/quickhellou/Recaptcha.ts` |
| Notice | `console/pyserver/templates/recaptcha_notice.html` | `videochat/pyserver/templates/recaptcha_notice.html` |

To protect another form: give a `<form>` a `data-recaptcha-action` (or add
`recaptchaToken('action')` to a script's request), and call
`recaptcha.verify(request, 'action', client_ip(request))` in its view.

While the keys are set, the Content-Security-Policy of both apps also allows
Google's reCAPTCHA script and frame (`www.google.com/recaptcha/`,
`www.gstatic.com/recaptcha/`).

## The badge

Google's floating badge is hidden: it would cover the call controls and
the widget. Google allows this when the form shows its notice instead
("This site is protected by reCAPTCHA and the Google Privacy Policy and
Terms of Service apply."), which every protected form does.

Mention reCAPTCHA and Google in the privacy policy as well.

## Checking it

- `scripts/check-recaptcha.sh` on the server prints the site key at every step
  (`prod.env`, docker compose, both containers, the live page), says where it
  changes, and asks Google whether it is a v3 key for your domains. It never
  prints the secret key, and can't check it: send a form and read the log.
- The apps log every check; read the lines with `./logs.sh`:

  | Line | Meaning |
  |---|---|
  | `accepted (score=0.9)` | fine |
  | `refused (... score=0.2 min=0.5 ...)` | taken for a bot |
  | `refused (... errors=['invalid-input-secret'])` | wrong secret key |
  | `without a token (browser: script not loaded ...)` | not a v3 key, or an ad blocker |
  | `without a token (browser: timeout while ...)` | Google slow or blocked |
  | `without a token (browser: nothing sent ...)` | a bot, or a page with an old script |
  | `Google not reachable` | the server can't reach Google; the form went through |

  The browser's console shows the same reason (`reCAPTCHA: no token for ...`).
- The reCAPTCHA admin console shows the score distribution per action. If
  real people get refused, lower `RECAPTCHA_MIN_SCORE` (for example `0.3`).
- `RECAPTCHA_SITE_KEY=... RECAPTCHA_SECRET_KEY=... tests/e2e/run.sh ...`
  runs the browser tests with reCAPTCHA on.
