import { Log } from '../../genb/base/utils/Log'
import { t } from '../i18n/I18n'

type QrFactory = typeof import('qrcode-generator')

let loading: Promise<QrFactory> = null

/** The QR code library, fetched as its own small bundle when first needed. */
function loadQr(): Promise<QrFactory> {
  if (!loading) {
    loading = new Promise<QrFactory>((resolve: (qr: QrFactory) => void, reject: (e: any) => void): void => {
      ;(require as any).ensure(
        [],
        (): void => {
          resolve(require('qrcode-generator'))
        },
        (reason: any): void => {
          loading = null
          reject(reason)
        },
        'qrcode'
      )
    })
  }
  return loading
}

/**
 * QR code of the room link in the invitation box: scanning it with a phone
 * joins the call from there.
 *
 * @export
 * @class InviteQr
 */
export class InviteQr {
  private static SVG_NS: string = 'http://www.w3.org/2000/svg'

  /**
   * Draws the code for `link` into the `.invite-qr` box and shows the box.
   *
   * @param {HTMLElement} box
   * @param {string} link
   */
  public static render(box: HTMLElement, link: string): void {
    if (!box || !link || box.dataset.link === link) {
      return
    }
    box.dataset.link = link
    loadQr()
      .then((qrcode: QrFactory): void => {
        if (box.dataset.link !== link) {
          return // a newer link was drawn meanwhile
        }
        const code = qrcode(0, 'M')
        code.addData(link)
        code.make()
        const target: HTMLElement = box.querySelector('.invite-qr__code') || box
        target.textContent = ''
        target.appendChild(InviteQr.svg(code))
        box.hidden = false
      })
      .catch((reason: any): void => {
        Log.warn('InviteQr: QR code not drawn', reason)
      })
  }

  /** One SVG path of dark squares, built with DOM calls (no markup strings). */
  private static svg(code: { getModuleCount(): number; isDark(row: number, col: number): boolean }): SVGElement {
    const count: number = code.getModuleCount()
    const margin: number = 2
    const size: number = count + margin * 2
    const parts: string[] = []
    for (let row: number = 0; row < count; row++) {
      for (let col: number = 0; col < count; col++) {
        if (code.isDark(row, col)) {
          parts.push(`M${col + margin} ${row + margin}h1v1h-1z`)
        }
      }
    }
    const svg: SVGElement = document.createElementNS(InviteQr.SVG_NS, 'svg') as SVGElement
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`)
    svg.setAttribute('shape-rendering', 'crispEdges')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', t('QR code of the room link'))
    const background = document.createElementNS(InviteQr.SVG_NS, 'rect')
    background.setAttribute('width', String(size))
    background.setAttribute('height', String(size))
    background.setAttribute('fill', '#ffffff')
    const path = document.createElementNS(InviteQr.SVG_NS, 'path')
    path.setAttribute('d', parts.join(''))
    path.setAttribute('fill', '#001588')
    svg.appendChild(background)
    svg.appendChild(path)
    return svg
  }
}
