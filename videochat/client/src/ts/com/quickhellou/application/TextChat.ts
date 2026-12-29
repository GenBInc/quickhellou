import { ChatContent } from './ChatContent'
import { t, displayName } from '../i18n/I18n'

/** How the chat reaches the others in the call. */
export interface ChatTransport {
  sendText(text: string): void
  /** Files travel in group (LiveKit) calls only. */
  canSendFiles(): boolean
  sendFile(file: File, onProgress: (progress: number) => void): Promise<void>
}

/** A file someone is sending: reported when it starts, as it comes and when done. */
export interface IncomingChatFile {
  id: string
  from: string
  name: string
  size: number
  mimeType: string
  /** 0..1 while it arrives. */
  progress?: number
  /** The finished file. */
  blob?: Blob
  failed?: boolean
}

interface FileBubble {
  element: HTMLElement
  status: HTMLElement
  bar: HTMLElement
}

const ICON_ATTACH: string =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5 12.6 19.9a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"/></svg>'
const ICON_SEND: string =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12 20 4l-4 16-4-6.5z"/><path d="M12 13.5 20 4"/></svg>'
const ICON_FILE: string =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>'
const ICON_DOWNLOAD: string =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg>'
const ICON_CLOSE: string =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'

/** Two messages from the same person this close together share one header. */
const GROUP_WINDOW_MS: number = 2 * 60 * 1000

/**
 * The call's text chat: messages with names and times, links, pictures and
 * files. Files can be attached with the paperclip, pasted (Ctrl+V, also a
 * screenshot) or dropped anywhere on the call. Enter sends, Shift+Enter
 * starts a new line. While the chat is closed, new messages show as a short
 * preview and a count on the chat button.
 */
export class TextChat {
  private list: HTMLElement
  private input: HTMLTextAreaElement
  private sendButton: HTMLButtonElement
  private attachButton: HTMLButtonElement
  private fileInput: HTMLInputElement
  private tray: HTMLElement
  private badge: HTMLElement
  private toast: HTMLButtonElement
  private dropOverlay: HTMLElement
  private lightbox: HTMLElement

  private pending: File[] = []
  private pendingUrls: string[] = []
  private unread: number = 0
  private lastSender: string = ''
  private lastTime: number = 0
  private incoming: { [id: string]: FileBubble } = {}
  private toastTimeout: number = 0
  private dragDepth: number = 0
  private filesSupported: boolean = true
  private sendQueue: Promise<void> = Promise.resolve()

  constructor(
    private root: HTMLElement,
    private chatButton: HTMLElement,
    private callView: HTMLElement,
    private transport: ChatTransport
  ) {
    this.build()
    this.setupEvents()
  }

  /** Group calls can carry files; calls without the SFU only text. */
  public setFilesSupported(isSupported: boolean): void {
    this.filesSupported = isSupported
    this.attachButton.hidden = !isSupported
    this.input.placeholder = isSupported
      ? t('Message, or paste / drop files')
      : t('Message')
  }

  public isOpen(): boolean {
    return !this.root.classList.contains('hidden')
  }

  public open(): void {
    this.root.classList.remove('hidden')
    this.setUnread(0)
    this.hideToast()
    this.scrollToEnd()
    // Not on phones: the keyboard would cover the call at once.
    if (!('ontouchstart' in window)) {
      this.input.focus()
    }
  }

  public close(): void {
    this.root.classList.add('hidden')
  }

  public toggle(): void {
    if (this.isOpen()) {
      this.close()
    } else {
      this.open()
    }
  }

  /** A text message from someone else. */
  public receiveText(text: string, from: string): void {
    const clean: string = String(text || '').slice(0, ChatContent.MAX_TEXT_LENGTH)
    if (!clean.trim()) {
      return
    }
    const bubble: HTMLElement = this.addBubble('in', displayName(from) || t('Guest'))
    bubble.innerHTML = ChatContent.toHTML(clean)
    this.notify(displayName(from) || t('Guest'), clean)
  }

  /** Progress of a file someone else is sending. */
  public receiveFile(file: IncomingChatFile): void {
    const name: string = ChatContent.cleanFileName(file.name)
    let entry: FileBubble = this.incoming[file.id]
    if (!entry) {
      const bubble: HTMLElement = this.addBubble('in', displayName(file.from) || t('Guest'))
      entry = this.fileCard(bubble, name, file.size)
      this.incoming[file.id] = entry
      const isPicture: boolean = ChatContent.isPreviewableImage(file.mimeType)
      this.notify(displayName(file.from) || t('Guest'), isPicture ? t('sent a picture') : t('sent {name}', { name }))
    }
    if (file.failed) {
      entry.status.textContent = `${ChatContent.formatBytes(file.size)} · ${t('Not received')}`
      entry.element.classList.add('chat-file--failed')
      delete this.incoming[file.id]
      return
    }
    if (file.blob) {
      delete this.incoming[file.id]
      this.finishFile(entry, file.blob, name, file.mimeType)
      return
    }
    this.setProgress(entry, file.progress || 0, t('Receiving'))
  }

  /** Forgets what was typed and attached (the call ended). */
  public reset(): void {
    this.clearPending()
    this.input.value = ''
    this.updateComposer()
    this.close()
    this.setUnread(0)
  }

  // ---------------------------------------------------------------- building

  private build(): void {
    this.root.classList.add('chat')
    this.root.innerHTML = `
      <div class="chat__header">
        <span class="chat__title">${t('Chat')}</span>
        <button type="button" class="chat__close" aria-label="${t('Close chat')}" title="${t('Close chat')}">${ICON_CLOSE}</button>
      </div>
      <div class="chat__messages" role="log" aria-live="polite">
        <p class="chat__empty">${t('Messages and files are seen by everyone in the call, and only while you are in it.')}</p>
      </div>
      <div class="chat__composer">
        <div class="chat__tray" hidden></div>
        <div class="chat__row">
          <button type="button" class="chat__attach" aria-label="${t('Attach files')}" title="${t('Attach files')}">${ICON_ATTACH}</button>
          <textarea class="chat__input" rows="1" maxlength="${ChatContent.MAX_TEXT_LENGTH}" placeholder="${t('Message, or paste / drop files')}" aria-label="${t('Message')}"></textarea>
          <button type="button" class="chat__send" aria-label="${t('Send')}" title="${t('Send')} (Enter)" disabled>${ICON_SEND}</button>
        </div>
        <p class="chat__hint">${t('Enter to send · Shift+Enter for a new line')}</p>
        <input class="chat__file-input" type="file" multiple hidden>
      </div>`
    this.list = this.root.querySelector('.chat__messages') as HTMLElement
    this.input = this.root.querySelector('.chat__input') as HTMLTextAreaElement
    this.sendButton = this.root.querySelector('.chat__send') as HTMLButtonElement
    this.attachButton = this.root.querySelector('.chat__attach') as HTMLButtonElement
    this.fileInput = this.root.querySelector('.chat__file-input') as HTMLInputElement
    this.tray = this.root.querySelector('.chat__tray') as HTMLElement

    this.badge = document.createElement('span')
    this.badge.className = 'chat-badge'
    this.badge.hidden = true
    this.chatButton.appendChild(this.badge)

    this.toast = document.createElement('button')
    this.toast.type = 'button'
    this.toast.className = 'chat-toast'
    this.toast.hidden = true
    // Over the videos, bottom left.
    ;(this.callView.querySelector('.column--video') || this.callView).appendChild(this.toast)

    this.dropOverlay = document.createElement('div')
    this.dropOverlay.className = 'chat-drop'
    this.dropOverlay.hidden = true
    this.dropOverlay.innerHTML = `<div class="chat-drop__box">${ICON_ATTACH}<span>${t('Drop files to share them in the chat')}</span></div>`
    document.body.appendChild(this.dropOverlay)

    this.lightbox = document.createElement('div')
    this.lightbox.className = 'chat-lightbox'
    this.lightbox.hidden = true
    this.lightbox.innerHTML = `
      <div class="chat-lightbox__bar">
        <span class="chat-lightbox__name"></span>
        <a class="chat-lightbox__download" title="${t('Download')}">${ICON_DOWNLOAD}<span>${t('Download')}</span></a>
        <button type="button" class="chat-lightbox__close" aria-label="${t('Close')}" title="${t('Close')} (Esc)">${ICON_CLOSE}</button>
      </div>
      <img class="chat-lightbox__image" alt="">`
    document.body.appendChild(this.lightbox)
  }

  private setupEvents(): void {
    this.chatButton.addEventListener('click', () => this.toggle())
    ;(this.root.querySelector('.chat__close') as HTMLElement).addEventListener('click', () => this.close())
    this.toast.addEventListener('click', () => this.open())

    this.input.addEventListener('input', () => this.updateComposer())
    this.input.addEventListener('keydown', (event: KeyboardEvent) => {
      // Not while an input method is composing (Japanese, Chinese...).
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        this.send()
      } else if (event.key === 'Escape' && !this.input.value) {
        this.close()
      }
    })
    this.input.addEventListener('paste', (event: ClipboardEvent) => {
      const files: File[] = TextChat.pastedFiles(event)
      if (files.length > 0) {
        event.preventDefault()
        this.addFiles(files, true)
      }
    })
    this.sendButton.addEventListener('click', () => this.send())
    this.attachButton.addEventListener('click', () => this.fileInput.click())
    this.fileInput.addEventListener('change', () => {
      this.addFiles(Array.prototype.slice.call(this.fileInput.files || []), false)
      this.fileInput.value = ''
    })

    // Ctrl+V of a screenshot anywhere on the call opens the chat with it.
    document.addEventListener('paste', (event: ClipboardEvent) => {
      if (!this.isCallShown() || event.defaultPrevented || TextChat.isTyping(event.target)) {
        return
      }
      const files: File[] = TextChat.pastedFiles(event)
      if (files.length > 0) {
        event.preventDefault()
        this.open()
        this.addFiles(files, true)
      }
    })

    // Files dragged over the call: drop them anywhere.
    document.addEventListener('dragenter', (event: DragEvent) => {
      if (!this.acceptsDrag(event)) {
        return
      }
      this.dragDepth++
      this.dropOverlay.hidden = false
    })
    document.addEventListener('dragover', (event: DragEvent) => {
      if (this.acceptsDrag(event)) {
        event.preventDefault()
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = 'copy'
        }
      }
    })
    document.addEventListener('dragleave', (event: DragEvent) => {
      if (!this.acceptsDrag(event)) {
        return
      }
      this.dragDepth = Math.max(0, this.dragDepth - 1)
      if (this.dragDepth === 0) {
        this.dropOverlay.hidden = true
      }
    })
    document.addEventListener('drop', (event: DragEvent) => {
      if (!this.acceptsDrag(event)) {
        return
      }
      event.preventDefault()
      this.dragDepth = 0
      this.dropOverlay.hidden = true
      const files: File[] = Array.prototype.slice.call((event.dataTransfer && event.dataTransfer.files) || [])
      if (files.length > 0) {
        this.open()
        this.addFiles(files, false)
      }
    })

    this.lightbox.addEventListener('click', (event: MouseEvent) => {
      const target: HTMLElement = event.target as HTMLElement
      if (target === this.lightbox || target.closest('.chat-lightbox__close')) {
        this.closeLightbox()
      }
    })
    document.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !this.lightbox.hidden) {
        this.closeLightbox()
      }
    })
  }

  // --------------------------------------------------------------- composing

  private updateComposer(): void {
    // Grow with the text, up to about six lines.
    this.input.style.height = 'auto'
    this.input.style.height = `${Math.min(this.input.scrollHeight, 140)}px`
    this.sendButton.disabled = !this.input.value.trim() && this.pending.length === 0
  }

  private addFiles(files: File[], isPasted: boolean): void {
    if (files.length === 0) {
      return
    }
    if (!this.filesSupported) {
      this.note(t('Files can be shared in group calls only.'))
      return
    }
    files.forEach((original: File) => {
      if (this.pending.length >= ChatContent.MAX_PENDING_FILES) {
        this.note(t('Up to {n} files at a time.', { n: ChatContent.MAX_PENDING_FILES }))
        return
      }
      if (original.size > ChatContent.MAX_FILE_BYTES) {
        this.note(t('{name} is larger than {size}.', { name: ChatContent.cleanFileName(original.name), size: ChatContent.formatBytes(ChatContent.MAX_FILE_BYTES) }))
        return
      }
      if (original.size === 0) {
        return
      }
      const name: string = isPasted
        ? ChatContent.pastedFileName(original.name, original.type)
        : ChatContent.cleanFileName(original.name)
      const file: File = name === original.name
        ? original
        : new File([original], name, { type: original.type, lastModified: original.lastModified })
      this.pending.push(file)
    })
    this.renderTray()
    this.updateComposer()
    this.input.focus()
  }

  private renderTray(): void {
    this.pendingUrls.forEach((url: string) => URL.revokeObjectURL(url))
    this.pendingUrls = []
    this.tray.textContent = ''
    this.tray.hidden = this.pending.length === 0
    this.pending.forEach((file: File, index: number) => {
      const chip: HTMLElement = document.createElement('div')
      chip.className = 'chat-chip'
      if (ChatContent.isPreviewableImage(file.type)) {
        const url: string = URL.createObjectURL(file)
        this.pendingUrls.push(url)
        const image: HTMLImageElement = document.createElement('img')
        image.className = 'chat-chip__thumb'
        image.src = url
        image.alt = ''
        chip.appendChild(image)
      } else {
        const icon: HTMLElement = document.createElement('span')
        icon.className = 'chat-chip__icon'
        icon.innerHTML = ICON_FILE
        chip.appendChild(icon)
      }
      const label: HTMLElement = document.createElement('span')
      label.className = 'chat-chip__label'
      const name: HTMLElement = document.createElement('span')
      name.className = 'chat-chip__name'
      name.textContent = file.name
      const size: HTMLElement = document.createElement('span')
      size.className = 'chat-chip__size'
      size.textContent = ChatContent.formatBytes(file.size)
      label.appendChild(name)
      label.appendChild(size)
      chip.appendChild(label)
      const remove: HTMLButtonElement = document.createElement('button')
      remove.type = 'button'
      remove.className = 'chat-chip__remove'
      remove.title = t('Remove {name}', { name: file.name })
      remove.setAttribute('aria-label', t('Remove {name}', { name: file.name }))
      remove.innerHTML = ICON_CLOSE
      remove.addEventListener('click', () => {
        this.pending.splice(index, 1)
        this.renderTray()
        this.updateComposer()
        this.input.focus()
      })
      chip.appendChild(remove)
      this.tray.appendChild(chip)
    })
  }

  private clearPending(): void {
    this.pending = []
    this.renderTray()
  }

  private send(): void {
    const text: string = this.input.value.replace(/\s+$/, '').replace(/^\s*\n/, '')
    const files: File[] = this.pending.slice()
    if (!text.trim() && files.length === 0) {
      return
    }
    this.clearPending()
    this.input.value = ''
    this.updateComposer()

    // Files first, then the words about them; one after another.
    files.forEach((file: File) => {
      const bubble: HTMLElement = this.addBubble('out', t('You'))
      const entry: FileBubble = this.fileCard(bubble, file.name, file.size)
      this.setProgress(entry, 0, t('Sending'))
      this.sendQueue = this.sendQueue.then(() =>
        this.transport
          .sendFile(file, (progress: number) => this.setProgress(entry, progress, t('Sending')))
          .then(
            () => this.finishFile(entry, file, file.name, file.type),
            () => {
              entry.status.textContent = `${ChatContent.formatBytes(file.size)} · ${t('Not sent')}`
              entry.element.classList.add('chat-file--failed')
            }
          )
      )
    })
    if (text.trim()) {
      const message: string = text.slice(0, ChatContent.MAX_TEXT_LENGTH)
      const bubble: HTMLElement = this.addBubble('out', t('You'))
      bubble.innerHTML = ChatContent.toHTML(message)
      this.sendQueue = this.sendQueue.then(() => this.transport.sendText(message))
    }
    this.scrollToEnd()
    this.input.focus()
  }

  // --------------------------------------------------------------- messages

  /** Adds a message and returns its bubble to fill. */
  private addBubble(direction: string, from: string): HTMLElement {
    const empty: Element | null = this.list.querySelector('.chat__empty')
    if (empty) {
      empty.remove()
    }
    const wasAtEnd: boolean =
      this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 60
    const now: number = Date.now()
    const sender: string = `${direction}:${from}`
    const isGrouped: boolean = sender === this.lastSender && now - this.lastTime < GROUP_WINDOW_MS
    this.lastSender = sender
    this.lastTime = now

    const message: HTMLElement = document.createElement('div')
    message.className = `chat-msg chat-msg--${direction}${isGrouped ? ' chat-msg--grouped' : ''}`
    if (!isGrouped) {
      const meta: HTMLElement = document.createElement('div')
      meta.className = 'chat-msg__meta'
      const name: HTMLElement = document.createElement('span')
      name.className = 'chat-msg__from'
      name.textContent = from
      const time: HTMLElement = document.createElement('time')
      time.textContent = ChatContent.formatTime(new Date(now))
      meta.appendChild(name)
      meta.appendChild(time)
      message.appendChild(meta)
    }
    const bubble: HTMLElement = document.createElement('div')
    bubble.className = 'chat-msg__bubble'
    message.appendChild(bubble)
    this.list.appendChild(message)
    if (direction === 'out' || wasAtEnd) {
      this.scrollToEnd()
    }
    return bubble
  }

  private fileCard(bubble: HTMLElement, name: string, size: number): FileBubble {
    bubble.classList.add('chat-msg__bubble--file')
    const card: HTMLElement = document.createElement('div')
    card.className = 'chat-file'
    card.innerHTML = `<span class="chat-file__icon">${ICON_FILE}</span>`
    const info: HTMLElement = document.createElement('span')
    info.className = 'chat-file__info'
    const title: HTMLElement = document.createElement('span')
    title.className = 'chat-file__name'
    title.textContent = name
    title.title = name
    const status: HTMLElement = document.createElement('span')
    status.className = 'chat-file__status'
    status.textContent = ChatContent.formatBytes(size)
    info.appendChild(title)
    info.appendChild(status)
    card.appendChild(info)
    const bar: HTMLElement = document.createElement('span')
    bar.className = 'chat-file__progress'
    bar.innerHTML = '<span></span>'
    card.appendChild(bar)
    bubble.appendChild(card)
    return { element: card, status, bar }
  }

  private setProgress(entry: FileBubble, progress: number, verb: string): void {
    const percent: number = Math.max(0, Math.min(100, Math.round((progress || 0) * 100)))
    const size: string = entry.status.textContent.split(' · ')[0]
    entry.status.textContent = `${size} · ${verb} ${percent}%`
    ;(entry.bar.firstChild as HTMLElement).style.width = `${percent}%`
  }

  /** The file is here (or sent): a picture to open, or a download. */
  private finishFile(entry: FileBubble, data: Blob, name: string, mimeType: string): void {
    const blob: Blob = ChatContent.safeBlob([data], mimeType)
    const url: string = URL.createObjectURL(blob)
    const card: HTMLElement = entry.element
    const size: string = ChatContent.formatBytes(data.size)
    if (ChatContent.isPreviewableImage(mimeType)) {
      const button: HTMLButtonElement = document.createElement('button')
      button.type = 'button'
      button.className = 'chat-image'
      button.title = `${name} (${size})`
      const image: HTMLImageElement = document.createElement('img')
      image.src = url
      image.alt = name
      image.addEventListener('load', () => this.keepAtEnd())
      button.appendChild(image)
      button.addEventListener('click', () => this.openLightbox(url, name))
      const bubble: HTMLElement = card.parentElement as HTMLElement
      bubble.classList.add('chat-msg__bubble--image')
      bubble.replaceChild(button, card)
      return
    }
    entry.status.textContent = size
    entry.bar.remove()
    const link: HTMLAnchorElement = document.createElement('a')
    link.className = 'chat-file__download'
    link.href = url
    link.download = name
    link.title = t('Download {name}', { name })
    link.setAttribute('aria-label', t('Download {name}', { name }))
    link.innerHTML = ICON_DOWNLOAD
    card.appendChild(link)
  }

  /** A line from the chat itself (not from a person). */
  private note(text: string): void {
    const note: HTMLElement = document.createElement('p')
    note.className = 'chat__note'
    note.textContent = text
    this.list.appendChild(note)
    this.lastSender = ''
    this.scrollToEnd()
  }

  private scrollToEnd(): void {
    this.list.scrollTop = this.list.scrollHeight
  }

  /** A picture that loads late must not leave the view scrolled up. */
  private keepAtEnd(): void {
    if (this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 400) {
      this.scrollToEnd()
    }
  }

  // ----------------------------------------------------------- notifications

  private notify(from: string, text: string): void {
    if (this.isOpen() && !document.hidden) {
      return
    }
    if (!this.isOpen()) {
      this.setUnread(this.unread + 1)
    }
    const preview: string = text.replace(/\s+/g, ' ').trim()
    this.toast.textContent = ''
    const name: HTMLElement = document.createElement('strong')
    name.textContent = from
    const body: HTMLElement = document.createElement('span')
    body.textContent = preview.length > 90 ? `${preview.slice(0, 90)}…` : preview
    this.toast.appendChild(name)
    this.toast.appendChild(body)
    this.toast.hidden = this.isOpen()
    window.clearTimeout(this.toastTimeout)
    this.toastTimeout = window.setTimeout(() => this.hideToast(), 6000)
  }

  private hideToast(): void {
    this.toast.hidden = true
  }

  private setUnread(count: number): void {
    this.unread = count
    this.badge.textContent = count > 9 ? '9+' : String(count)
    this.badge.hidden = count === 0
  }

  private openLightbox(url: string, name: string): void {
    ;(this.lightbox.querySelector('.chat-lightbox__image') as HTMLImageElement).src = url
    ;(this.lightbox.querySelector('.chat-lightbox__name') as HTMLElement).textContent = name
    const download: HTMLAnchorElement = this.lightbox.querySelector('.chat-lightbox__download') as HTMLAnchorElement
    download.href = url
    download.download = name
    this.lightbox.hidden = false
    ;(this.lightbox.querySelector('.chat-lightbox__close') as HTMLElement).focus()
  }

  private closeLightbox(): void {
    this.lightbox.hidden = true
    ;(this.lightbox.querySelector('.chat-lightbox__image') as HTMLImageElement).removeAttribute('src')
  }

  // ----------------------------------------------------------------- helpers

  private isCallShown(): boolean {
    return !this.callView.classList.contains('hidden')
  }

  private acceptsDrag(event: DragEvent): boolean {
    const types: any = event.dataTransfer && event.dataTransfer.types
    const hasFiles: boolean = !!types && Array.prototype.indexOf.call(types, 'Files') >= 0
    return hasFiles && this.isCallShown() && this.filesSupported
  }

  /**
   * Files in a paste. Copied text wins: rich text (from Word, say) also comes
   * with a picture of itself, which must not turn into an attachment.
   */
  private static pastedFiles(event: ClipboardEvent): File[] {
    const data: DataTransfer | null = event.clipboardData
    if (!data) {
      return []
    }
    if ((data.getData('text/plain') || '').trim()) {
      return []
    }
    const files: File[] = Array.prototype.slice.call(data.files || [])
    if (files.length > 0) {
      return files
    }
    // Some browsers list a pasted screenshot only as an item.
    const fromItems: File[] = []
    Array.prototype.forEach.call(data.items || [], (item: DataTransferItem) => {
      if (item.kind === 'file') {
        const file: File | null = item.getAsFile()
        if (file) {
          fromItems.push(file)
        }
      }
    })
    return fromItems
  }

  private static isTyping(target: EventTarget | null): boolean {
    const element: HTMLElement = target as HTMLElement
    if (!element || !element.tagName) {
      return false
    }
    const tag: string = element.tagName.toLowerCase()
    return tag === 'input' || tag === 'textarea' || element.isContentEditable
  }
}
