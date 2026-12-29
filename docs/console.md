# Quick Hellou Helpdesk application

Manages helpdesk application:
* add video chat help desk dot on every page using js bundle
* manage coming video chats requests using admin help desk console
* more to come soon, we're working on improvements and new features ... stay tuned.


# Widgets on customer sites

The install code is one script tag:
`<script src="https://<console>/dashboard/widget/<uuid>.js" async></script>`.
That loader (`templates/embed/loader.js`) adds the widget's iframe and resizes
it when the widget asks to by `postMessage` (only messages from the console's
origin and that iframe count). Install codes from before keep working: their
old script URL now returns the same loader.

A widget runs in an iframe (`/dashboard/widget_content/<id>`) on the site in
its URL field. That page sends `Content-Security-Policy: frame-ancestors`
with the console itself, that site and its subdomains, over http and https
(`dashboard/util/embed.py`); every other console page keeps
`X-Frame-Options: SAMEORIGIN`. A widget whose URL holds no usable host name
may be framed anywhere (a warning is logged): fix its URL in the console.

A widget shows as installed (widget list, widget page) once it has loaded on
its site.

# Appointment calendar invites

The "appointment accepted" email carries `invite.ics`; it and the reminders
link to Google Calendar, Outlook and the same file at
`/dashboard/appointment/calendar/<uuid>.ics` (`dashboard/util/calendar.py`).
The event lasts one slot of the operator who set up the widget (their time
interval, 30 minutes by default).

# Live video calls

Operators set **Available / Away** in the console's top bar (kept per
browser). While available, the console polls `/dashboard/live/poll` every
4 seconds, and that keeps the operator online for 30 seconds.

A widget offers "video call now" (and its badge shows a green dot) while one
of its operators is online: the operators assigned to the widget, else the
operators of its account. The visitor leaves a name and an email or phone
number, and the call rings for 60 seconds on every online operator's console:
a card with Accept / Decline, a ring, and a browser notification when the tab
is in the background. The first operator to accept gets it; the room opens in
a new tab for the operator, and the visitor's widget offers "Join the video
call" into the same room. Each call is stored as a `Communication` with a
video call session.

A call nobody answers (nobody accepted in 60 seconds, everyone online
declined, or the visitor stopped waiting) is emailed to the widget's operators
(online or not) with the visitor's name and contact, so they can call back;
the visitor is told so and offered to book a time. The email goes out once,
in the background after the status change is saved. Calls nobody polls any
more (visitor and operators gone) are ended by a job every minute, which also
sends their email (`dashboard/util/reminders.py`).

**Calls** in the menu (`/dashboard/calls/`) lists the last 200 calls of the
operator's widgets: when, visitor, contact, widget, result (answered by whom,
missed, declined, gave up) and how long the visitor waited, with the last
7 days' totals and a "Not answered" filter.

Code: `dashboard/live.py`, `client/src/js/com/quickhellou/dashboard/LiveCalls.js`
(console), `client/src/js/com/quickhellou/widget/LiveCallView.js` (widget).
A visitor may start 10 calls an hour per IP address.

# Front end

Every page extends `templates/layout.html` (through `accounts/base.html`,
`dashboard/base.html` or `front/base.html`), which sets the CSRF token in
`<meta name="csrf-token">` for scripts.

Templates have no inline scripts, `<style>` blocks or `onclick` handlers: the
Content-Security-Policy blocks them, and a test fails on them. Behaviour goes
in the bundles (`console/client/src/js`); for the common cases templates use
data attributes (`PageActions.js`):

- `data-post-url="/x"`: a link or switch that changes data, sent as a POST
  form with the CSRF token (`data-confirm="..."` asks first);
- `data-click="#id"`: clicks another element, e.g. a hidden file input;
- `data-submit="#id"`: submits a form;
- `data-submit-on-change`: on an input, submits its form when it changes.

The Raleway font is served by the console (`console/static/fonts`), so neither
the console nor the widget loads anything from Google.

# Static files

`./build.sh` builds the bundles into `console/client/dist` (not in git),
which docker-compose mounts as `pyserver/bundles`. When the app starts,
`collectstatic` copies them and `console/static` (images, fonts, vendor
files) to `pyserver/staticfiles`, adding copies with a content hash in the
name (`css/dashboard.3f2a9c1b7e04.css`) that browsers cache for a year
(`console/storage.py`). A deploy therefore shows up at once, and the plain
names keep working for old links (emails, old widget install codes).
`./deploy.sh` restarts the apps on every deploy, so this always runs.

With `DJANGO_DEBUG=True` (development) the plain names are used, so files
written by `npm run watch` show up without `collectstatic`.

# Security headers

HTML pages get a Content-Security-Policy (scripts, fonts and connections from
the console only; styles also allow inline `style="..."`) and a
Permissions-Policy (no camera, microphone or location: calls open in the
video chat) from `console/security_headers.py`. The widget page keeps its
own frame-ancestors (the widget's site). Django's admin is left out. With
HTTPS, Strict-Transport-Security is sent for a year.

Browsers send what the policy blocked to `/csp-report/` (`report-uri`, and
`report-to` with a `Reporting-Endpoints` header). Each report is written to
the app log once, as a `csp` warning: the directive, what was blocked and the
page, without query strings. The same report again is skipped for ten
minutes, one address is logged at most 60 times in ten minutes, and bodies
over 16 KB are refused. Read them with `./logs.sh` and look for `csp`.

- `CONSOLE_CSP_REPORT_ONLY=True` only reports violations in the browser
  console instead of blocking them.
- `CONSOLE_HSTS_SECONDS=0` turns Strict-Transport-Security off.

`/robots.txt` keeps search engines out of the dashboard, the widget's pages
(under `/dashboard/`), the API and the admin (`console/seo.py`): only the
login and sign-up pages are public.

# Languages

The console, the widget and the emails come in English, Polish, German and
Spanish: operators pick theirs at the top of the dashboard, each widget has a
language setting, and visitors get emails in the language they booked in. See
[i18n.md](i18n.md#the-console).

# Configuration

## Environment params

Update keys in the `.env` configuration file.

## App port
[/console/pyserver/Dockerfile](https://github.com/GenBInc/quickhellou/blob/main/console/pyserver/Dockerfile)

EXPOSE 8081 -> should be the same as in .env file


## App ssl_cert/key paths
Place your SSL cert and matching key here -> [/console/pyserver/ssl](https://github.com/GenBInc/quickhellou/tree/main/console/pyserver/ssl)
Files should match cert & key names in .env file

## Collider port/tls
[/goserver/src/collidermain/main.go](https://github.com/GenBInc/quickhellou/blob/main/goserver/src/collidermain/main.go)

var port -> -> should be the same as in .env file
var tls -> true/false (recommended true)

## Collider ssl_cert/key paths

[/goserver/src/collider/collider.go](https://github.com/GenBInc/quickhellou/blob/main/goserver/src/collider/collider.go)

e = server.ListenAndServeTLS("/goserver/ssl/your.crt", "/goserver/ssl/your.key")

Place your SSL cert and matching key here -> [/goserver/ssl](https://github.com/GenBInc/quickhellou/tree/main/goserver/ssl)
