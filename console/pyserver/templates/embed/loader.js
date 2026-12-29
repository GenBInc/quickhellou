{% load i18n %}{% autoescape off %}/* Quick Hellou widget loader: adds the widget to this page in an iframe.
   The widget runs on the console's own origin; the two talk by postMessage. */
(function () {
  'use strict';
  var config = {{ config }};
  if (window.__quickHellouWidget) {
    return;
  }
  window.__quickHellouWidget = true;

  var SIZES = {
    expand: 'js-expanded',
    expand_contact: 'js-expanded js-expanded--large',
    expand_schedule: 'js-expanded js-expanded--large',
    expand_live: 'js-expanded js-expanded--large',
    collapse: ''
  };

  function start() {
    var css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = config.css;
    document.head.appendChild(css);

    var frame = document.createElement('iframe');
    frame.id = 'qh_iframe';
    frame.title = 'Quick Hellou';
    frame.setAttribute('aria-label', '{% translate "Quick Hellou: talk to us" as label %}{{ label|escapejs }}');
    frame.src = config.frame + '?site=' + encodeURIComponent(window.location.hostname.toLowerCase());
    document.body.appendChild(frame);

    window.addEventListener('message', function (event) {
      var data = event.data;
      if (event.origin !== config.origin || event.source !== frame.contentWindow ||
          !data || data.qh !== 1 || !SIZES.hasOwnProperty(data.type)) {
        return;
      }
      frame.className = SIZES[data.type];
    });
  }

  if (document.body) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start);
  }
})();
{% endautoescape %}
