/**
 * Events between the widget's views (the badge, the schedule, the contact
 * and live call panels), all inside the widget's iframe.
 *
 * The widget runs in an iframe on the customer's site, a different origin:
 * it cannot reach that page's document. Events that change the widget's size
 * (expand / collapse) are also posted to the page, where the loader
 * (templates/embed/loader.js) resizes the iframe.
 */
const PAGE_EVENTS = ['expand', 'expand_contact', 'expand_schedule', 'expand_live', 'collapse']

const target = new EventTarget()
const dispatchLocally = target.dispatchEvent.bind(target)

target.dispatchEvent = (event) => {
  if (PAGE_EVENTS.indexOf(event.type) >= 0 && window.parent !== window) {
    // Only the event name: nothing about the visitor leaves the iframe.
    window.parent.postMessage({ qh: 1, type: event.type }, '*')
  }
  return dispatchLocally(event)
}

export const ExtDispatcher = target
