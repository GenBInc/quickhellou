import { ExtDispatcher } from './ExtDispatcher'

/** While nobody is online: how often to ask again. */
const STATUS_POLL_MS = 20000
/** While the call rings: how often to ask whether it was answered. */
const RING_POLL_MS = 2000

/**
 * Live video call with an operator, from the widget.
 *
 * While an operator is online, the badge shows a green dot and the schedule
 * panel offers "video call now". The visitor leaves a name and an email or
 * phone number, the call rings in the console (dashboard/live.py), and once
 * an operator accepts, "Join the video call" opens the video chat room in a
 * new tab.
 *
 * Stages of the panel (data-stage): form, ringing, accepted, ended.
 */
export class LiveCallView {
  constructor(service, onBook) {
    this.service = service
    this.onBook = onBook
    this.root = document.querySelector('.qh-root')
    this.element = document.querySelector('#qh_l_frame')
    this.strip = document.querySelector('.qh-live-strip')
    this.form = this.element.querySelector('.qh-live__stage--form')
    this.error = this.element.querySelector('.qh-live__error')
    this.followUp = this.element.querySelector('.qh-live__followup')
    this.noFollowUp = this.element.querySelector('.qh-live__no-followup')
    this.online = false
    this.operator = ''
    this.callId = null
    this.roomUrl = null
    this.statusTimer = 0
    this.ringTimer = 0
    this.ringUntil = 0
  }

  init() {
    this.strip.addEventListener('click', () => this.open())
    this.element.querySelector('.qh-live__close').addEventListener('click', () => this.close())
    this.element.querySelector('.qh-live__cancel').addEventListener('click', () => this.cancel())
    this.element.querySelector('.qh-live__join').addEventListener('click', () => this.join())
    this.element.querySelector('.qh-live__book').addEventListener('click', () => {
      this.close()
      this.onBook()
    })
    this.form.addEventListener('submit', (event) => {
      event.preventDefault()
      this.start()
    })
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.checkOnline()
      }
    })
    // The visitor closes the page while it rings: the operators stop seeing it.
    window.addEventListener('pagehide', () => {
      if (this.callId && this.stage() === 'ringing') {
        navigator.sendBeacon(`${this.service.consoleAppUrl}/dashboard/live/call/${this.callId}/cancel`)
      }
    })
    this.checkOnline()
  }

  /** Asks whether anyone is online, now and then again later. */
  async checkOnline() {
    window.clearTimeout(this.statusTimer)
    if (!document.hidden) {
      try {
        const status = await this.service.liveStatus()
        this.showOnline(!!status.online, status.operator || '')
      } catch (e) {
        this.showOnline(false, '')
      }
    }
    this.statusTimer = window.setTimeout(() => this.checkOnline(), STATUS_POLL_MS)
  }

  showOnline(online, operator) {
    this.online = online
    if (operator) {
      this.operator = operator
    }
    this.root.classList.toggle('qh-live-online', online)
    this.strip.hidden = !online
    this.setOperatorName(this.operator)
  }

  setOperatorName(name) {
    document.querySelectorAll('.qh-live__operator').forEach((el) => {
      if (name) {
        el.textContent = name
      }
    })
    const strip = this.strip.querySelector('.qh-live-strip__who')
    if (strip && name) {
      strip.textContent = (this.strip.dataset.who || '{name} is').replace('{name}', name)
    }
  }

  stage() {
    return this.element.dataset.stage
  }

  /**
   * The end of a call that rang (|contact| given): the operators got its
   * details by email and will get back to the visitor. Without: nobody was
   * there to call (booking is the way).
   */
  showEnded(contact) {
    this.element.querySelector('.qh-live__contact').textContent = contact || ''
    this.followUp.hidden = !contact
    this.noFollowUp.hidden = !!contact
    this.setStage('ended')
  }

  setStage(stage) {
    this.element.dataset.stage = stage
    const focusable = this.element.querySelector(
      `.qh-live__stage--${stage} input, .qh-live__stage--${stage} button`
    )
    if (focusable) {
      focusable.focus()
    }
  }

  open() {
    this.element.classList.add('js-expanded')
    ExtDispatcher.dispatchEvent(new CustomEvent('expand_live', { detail: { source: 'live' } }))
    if (this.stage() !== 'ringing' && this.stage() !== 'accepted') {
      this.setStage('form')
    }
  }

  close() {
    if (this.stage() === 'ringing') {
      this.cancel()
    }
    this.element.classList.remove('js-expanded')
    ExtDispatcher.dispatchEvent(new CustomEvent('collapse', { detail: { source: 'live' } }))
  }

  /** Hides the panel without telling the page (another panel takes over). */
  hide() {
    this.element.classList.remove('js-expanded')
  }

  async start() {
    const name = this.form.elements.name.value.trim()
    const contact = this.form.elements.email_or_phone.value.trim()
    if (!name || !contact) {
      this.error.textContent =
        this.error.dataset.missing || 'Please fill in your name and an email or phone number.'
      return
    }
    this.error.textContent = ''
    this.form.querySelector('button').disabled = true
    try {
      const reply = await this.service.startLiveCall(name, contact)
      if (reply.status === 'ringing') {
        this.callId = reply.call
        this.ringUntil = Date.now() + ((reply.ring_seconds || 60) + 15) * 1000
        this.setStage('ringing')
        this.pollCall()
      } else if (reply.status === 'robot') {
        this.error.textContent =
          this.error.dataset.robot || 'We could not confirm that you are not a robot. Please try again.'
      } else if (reply.status === 'invalid') {
        this.error.textContent =
          this.error.dataset.invalid || 'Please check your email or phone number.'
      } else {
        this.showOnline(false, '')
        this.showEnded('')
      }
    } catch (e) {
      this.error.textContent =
        this.error.dataset.failed || 'Something went wrong, please try again.'
    } finally {
      this.form.querySelector('button').disabled = false
    }
  }

  async pollCall() {
    window.clearTimeout(this.ringTimer)
    if (!this.callId || this.stage() !== 'ringing') {
      return
    }
    let reply = null
    try {
      reply = await this.service.liveCallStatus(this.callId)
    } catch (e) {
      // a network hiccup: ask again
    }
    if (reply && reply.status === 'accepted' && reply.room_url) {
      this.roomUrl = reply.room_url
      this.setOperatorName(reply.operator || '')
      this.setStage('accepted')
      return
    }
    if ((reply && reply.status !== 'ringing') || Date.now() > this.ringUntil) {
      this.callId = null
      this.showEnded(this.form.elements.email_or_phone.value.trim())
      this.checkOnline()
      return
    }
    this.ringTimer = window.setTimeout(() => this.pollCall(), RING_POLL_MS)
  }

  async cancel() {
    const callId = this.callId
    this.callId = null
    window.clearTimeout(this.ringTimer)
    this.setStage('form')
    if (callId) {
      try {
        await this.service.cancelLiveCall(callId)
      } catch (e) {
        // it runs out on its own
      }
    }
  }

  /** Opens the room in a new tab (a click: browsers allow the new tab). */
  join() {
    if (this.roomUrl) {
      window.open(this.roomUrl, '_blank', 'noopener')
    }
  }
}
