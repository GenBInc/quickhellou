/**
 * Live video calls from the website widgets, on every console page.
 *
 * The "Available / Away" switch in the top bar says whether this operator
 * takes calls; the choice is kept in this browser. While available the page
 * polls dashboard/live/poll, which keeps the operator online for the widgets
 * and returns the calls ringing for them. A ringing call shows a card with
 * Accept / Decline, plays a ring and, in a background tab, a browser
 * notification. Accept opens the video chat room in a new tab; the visitor's
 * widget then offers "Join the video call".
 */
const STORAGE_KEY = 'qh.live.available'
const DISMISSED_KEY = 'qh.live.dismissed'
const DEFAULT_POLL_MS = 4000
const TITLE_PREFIX = '📞 '

/**
 * Texts in the operator's language: data-* attributes of .live-calls
 * (dataset keys below), with {name} style placeholders; English otherwise.
 */
let texts = {}

function t(key, fallback, values = {}) {
  return Object.keys(values).reduce(
    (text, name) => text.split(`{${name}}`).join(String(values[name])),
    texts[key] || fallback
  )
}

export class LiveCalls {
  constructor() {
    this.toggle = document.querySelector('.live-toggle')
    this.container = document.querySelector('.live-calls')
    this.csrf = (document.querySelector('meta[name=csrf-token]') || {}).content || ''
    this.available = false
    this.timer = 0
    this.calls = new Map()
    this.notified = new Set()
    this.audio = null
    this.ringTimer = 0
    this.title = document.title
    this.dismissed = new Set(LiveCalls.load(DISMISSED_KEY, []))
    texts = this.container ? this.container.dataset : {}
  }

  static load(key, fallback) {
    try {
      const value = window.localStorage.getItem(key)
      return value === null ? fallback : JSON.parse(value)
    } catch (e) {
      return fallback
    }
  }

  static save(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value))
    } catch (e) {
      // storage blocked: for this page only
    }
  }

  init() {
    if (!this.toggle || !this.container) {
      return
    }
    this.toggle.addEventListener('click', () => this.setAvailable(!this.available, true))
    // Closing the console: away at once, not after the online timeout.
    window.addEventListener('pagehide', () => {
      if (this.available && navigator.sendBeacon) {
        const data = new FormData()
        data.append('available', '0')
        data.append('csrfmiddlewaretoken', this.csrf)
        navigator.sendBeacon('/dashboard/live/poll', data)
      }
    })
    // Another console tab switched: follow it.
    window.addEventListener('storage', (event) => {
      if (event.key === STORAGE_KEY) {
        this.setAvailable(LiveCalls.load(STORAGE_KEY, false), false)
      }
    })
    this.setAvailable(LiveCalls.load(STORAGE_KEY, false), false)
  }

  /**
   * @param {boolean} available
   * @param {boolean} byClick a click: sound and notifications may be set up
   */
  setAvailable(available, byClick) {
    this.available = available
    LiveCalls.save(STORAGE_KEY, available)
    this.toggle.classList.toggle('is-available', available)
    this.toggle.setAttribute('aria-pressed', String(available))
    this.toggle.querySelector('.live-toggle__label').textContent = available
      ? t('available', 'Available')
      : t('away', 'Away')
    this.toggle.title = available
      ? t('availableTitle', 'You take video calls from your website widgets. Click to go away.')
      : t('awayTitle', 'Click to take video calls from your website widgets.')
    if (byClick && available) {
      this.unlockSound()
      if (window.Notification && Notification.permission === 'default') {
        Notification.requestPermission()
      }
    }
    window.clearTimeout(this.timer)
    this.poll()
  }

  async poll() {
    window.clearTimeout(this.timer)
    let reply = null
    try {
      const body = new URLSearchParams({ available: this.available ? '1' : '0' })
      const response = await fetch('/dashboard/live/poll', {
        method: 'POST',
        body,
        credentials: 'same-origin',
        headers: { 'X-CSRFToken': this.csrf },
      })
      if (response.ok && (response.headers.get('Content-Type') || '').includes('json')) {
        reply = await response.json()
      } else if (response.status === 403 || response.redirected) {
        // signed out, or not an operator
        this.showCalls([])
        return
      }
    } catch (e) {
      // offline for a moment: try again
    }
    if (!this.available) {
      this.showCalls([])
      return
    }
    if (reply) {
      this.showCalls(reply.calls || [])
    }
    const pollMs = reply && reply.poll_seconds ? reply.poll_seconds * 1000 : DEFAULT_POLL_MS
    this.timer = window.setTimeout(() => this.poll(), pollMs)
  }

  showCalls(calls) {
    const ringing = calls.filter((call) => !this.dismissed.has(call.id))
    const ids = new Set(ringing.map((call) => call.id))
    // Calls that stopped ringing (taken, cancelled, missed).
    this.calls.forEach((card, id) => {
      if (!ids.has(id) && !card.classList.contains('is-busy')) {
        card.remove()
        this.calls.delete(id)
      }
    })
    ringing.forEach((call) => {
      let card = this.calls.get(call.id)
      if (!card) {
        card = this.createCard(call)
        this.calls.set(call.id, card)
        this.container.appendChild(card)
        this.notify(call)
      }
      card.querySelector('.live-call__waiting').textContent = LiveCalls.waiting(call.waiting)
    })
    // Forget dismissed calls that no longer ring.
    this.dismissed.forEach((id) => {
      if (!calls.some((call) => call.id === id)) {
        this.dismissed.delete(id)
      }
    })
    LiveCalls.save(DISMISSED_KEY, Array.from(this.dismissed))
    this.updateRinging()
  }

  static waiting(seconds) {
    return seconds < 5
      ? t('justNow', 'just now')
      : t('waiting', 'waiting {seconds} s', { seconds })
  }

  createCard(call) {
    const card = document.createElement('div')
    card.className = 'live-call'
    card.setAttribute('role', 'alertdialog')
    card.setAttribute('aria-label', t('callFrom', 'Incoming video call from {name}', { name: call.name }))
    const text = (className, value) => {
      const el = document.createElement('p')
      el.className = className
      el.textContent = value
      return el
    }
    card.appendChild(text('live-call__kicker', t('incoming', 'Incoming video call')))
    card.appendChild(text('live-call__name', call.name))
    if (call.contact) {
      card.appendChild(text('live-call__meta', call.contact))
    }
    card.appendChild(text('live-call__meta', `${call.widget} · ${call.site}`))
    card.appendChild(text('live-call__waiting', LiveCalls.waiting(call.waiting)))
    const actions = document.createElement('div')
    actions.className = 'live-call__actions'
    const button = (className, label, onClick) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.className = `live-call__button ${className}`
      el.textContent = label
      el.addEventListener('click', onClick)
      actions.appendChild(el)
      return el
    }
    button('live-call__button--decline', t('decline', 'Decline'), () => this.decline(call, card))
    const accept = button('live-call__button--accept', t('accept', 'Accept'), () => this.accept(call, card))
    card.appendChild(actions)
    window.setTimeout(() => accept.focus(), 0)
    return card
  }

  async accept(call, card) {
    // Opened within the click, or the browser blocks the tab.
    const tab = window.open('', '_blank')
    card.classList.add('is-busy')
    this.stopRing()
    let reply = {}
    try {
      const response = await fetch(`/dashboard/live/call/${call.id}/accept`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRFToken': this.csrf },
      })
      reply = await response.json()
    } catch (e) {
      reply = { status: 'error' }
    }
    if (reply.status === 'accepted' && reply.room_url) {
      if (tab) {
        tab.opener = null
        tab.location.href = reply.room_url
      } else {
        window.location.href = reply.room_url
      }
      this.endCard(call, card, t('took', 'You took the call'))
    } else {
      if (tab) {
        tab.close()
      }
      const why = {
        accepted: t('colleagueTook', 'A colleague took the call'),
        cancelled: t('hungUp', 'The caller hung up'),
        missed: t('missed', 'The call was missed'),
      }
      this.endCard(call, card, why[reply.status] || t('notTaken', 'The call could not be taken'))
    }
  }

  async decline(call, card) {
    this.dismissed.add(call.id)
    LiveCalls.save(DISMISSED_KEY, Array.from(this.dismissed))
    card.remove()
    this.calls.delete(call.id)
    this.updateRinging()
    try {
      await fetch(`/dashboard/live/call/${call.id}/decline`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRFToken': this.csrf },
      })
    } catch (e) {
      // it stops ringing on its own
    }
  }

  /** Shows the outcome on the card for a moment, then removes it. */
  endCard(call, card, message) {
    this.dismissed.add(call.id)
    LiveCalls.save(DISMISSED_KEY, Array.from(this.dismissed))
    card.querySelector('.live-call__actions').remove()
    card.querySelector('.live-call__waiting').textContent = message
    window.setTimeout(() => {
      card.remove()
      this.calls.delete(call.id)
      this.updateRinging()
    }, 4000)
  }

  /** Ring and title while a call waits. */
  updateRinging() {
    const waiting = Array.from(this.calls.values()).some((card) => !card.classList.contains('is-busy'))
    if (waiting && !this.ringTimer) {
      this.ring()
      this.ringTimer = window.setInterval(() => this.ring(), 2500)
    } else if (!waiting) {
      this.stopRing()
    }
  }

  stopRing() {
    window.clearInterval(this.ringTimer)
    this.ringTimer = 0
    document.title = this.title
  }

  ring() {
    document.title = document.title.startsWith(TITLE_PREFIX)
      ? this.title
      : TITLE_PREFIX + t('ringTitle', 'Incoming call - {title}', { title: this.title })
    const ctx = this.audio
    if (!ctx || ctx.state !== 'running') {
      return
    }
    // Two soft tones, like a phone.
    ;[0, 0.35].forEach((offset) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = offset ? 660 : 880
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset)
      gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + offset + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.3)
      osc.connect(gain).connect(ctx.destination)
      osc.start(ctx.currentTime + offset)
      osc.stop(ctx.currentTime + offset + 0.32)
    })
  }

  /** Browsers allow sound only after a click on the page. */
  unlockSound() {
    const AudioContext = window.AudioContext || window.webkitAudioContext
    if (!AudioContext) {
      return
    }
    if (!this.audio) {
      this.audio = new AudioContext()
    }
    if (this.audio.state === 'suspended') {
      this.audio.resume()
    }
  }

  notify(call) {
    if (this.notified.has(call.id)) {
      return
    }
    this.notified.add(call.id)
    if (!document.hidden || !window.Notification || Notification.permission !== 'granted') {
      return
    }
    const notification = new Notification(t('incoming', 'Incoming video call'), {
      body: `${call.name} (${call.widget})`,
      tag: `qh-live-${call.id}`,
      requireInteraction: true,
    })
    notification.onclick = () => {
      window.focus()
      notification.close()
    }
  }
}
