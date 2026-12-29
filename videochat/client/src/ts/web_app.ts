import '../scss/web_app.scss'

import { HTMLUtils } from './com/genb/base/utils/HTMLUtils'
import { Log } from './com/genb/base/utils/Log'
import { StringUtils } from './com/genb/base/utils/StringUtils'
import { AppController } from './com/quickhellou/AppController'
import { AppControllerEvent } from './com/quickhellou/AppControllerEvent'
import { Analytics } from './com/quickhellou/Analytics'
import { LanguageSwitcher } from './com/quickhellou/i18n/LanguageSwitcher'

import 'expose-loader?exposes=videochat!./comProxy'

let appController: AppController
// TODO: checkout
/*Log.setEnvironment(environment)
Log.log(
  `Quick Hellou v. ${version} ${environment} build (webrtc-adapter v. 8.1.0)`
)*/

/**
 * Real visible viewport height for browsers without CSS `dvh` support
 * (older Samsung Internet / Chrome on Android): 100vh there includes the area
 * behind the browser toolbars, which pushed the bottom bar off screen.
 * CSS uses calc(var(--app-vh) * 100) as the fallback.
 */
const updateAppViewportHeight = (): void => {
  const height: number =
    (window as any).visualViewport && (window as any).visualViewport.height
      ? (window as any).visualViewport.height
      : window.innerHeight
  document.documentElement.style.setProperty('--app-vh', `${height * 0.01}px`)
}
updateAppViewportHeight()
window.addEventListener('resize', updateAppViewportHeight)
window.addEventListener('orientationchange', updateAppViewportHeight)
if ((window as any).visualViewport) {
  ;(window as any).visualViewport.addEventListener('resize', updateAppViewportHeight)
}

Analytics.start()
LanguageSwitcher.init()

window.addEventListener('load', (): void => {
  preinit()
})

const preinit = () => {
  const roomIdElement = document.querySelector('meta[name="room_id"]')
  if (roomIdElement !== null) {
    const roomId = roomIdElement.getAttribute('content')
    if (StringUtils.isNotEmpty(roomId)) {
      init(roomId, getInitType(), getVideoAppUrl())
    } else {
      setTimeout(reinit, 1000)
    }
  } else {
    Log.warn('No room parameter.')
  }
}

const init = (roomId: string, initType: string, videoAppUrl: string) => {
  appController = new AppController(roomId, initType, videoAppUrl)
  Log.log('init', roomId, initType, videoAppUrl)
  appController.addEventListener(
    AppControllerEvent.INITIALIZED,
    (): void => {
      const main: HTMLElement = HTMLUtils.get('div.main')
      main.classList.add('js-visible')

      // remove loader after when the main element is visible
      setTimeout((): void => {
        if (HTMLUtils.exists('div.loader')) {
          const loader: HTMLElement = HTMLUtils.get('div.loader')
          loader.remove()
        }
      }, 1000)

      // service workers facade
      // new ServiceWorkers()
    },
    this
  )

  appController.addEventListener(
    AppControllerEvent.DESTROY,
    (): void => {
      appController = null
      preinit()
    },
    this
  )

  appController.init()
}

const reinit = () => {
  const roomId = document
    .querySelector('meta[name="room_id"]')
    .getAttribute('content')
  if (StringUtils.isNotEmpty(roomId)) {
    init(roomId, getInitType(), getVideoAppUrl())
  } else {
    setTimeout(() => reinit(), 2000)
  }
}

const getInitType = () => {
  const metaInitType = document.querySelector('meta[name="init"]')
  const urlParams = new URLSearchParams(window.location.search)
  const initType = urlParams.get('init')
  if (initType !== null) {
    return initType
  }

  if (metaInitType !== null) {
    return metaInitType.getAttribute('content')
  }

  return ''
}

const getVideoAppUrl = () => {
  const metaVideoAppUrl = document.querySelector('meta[name="video_app_url"]')
  if (metaVideoAppUrl !== null) {
    return metaVideoAppUrl.getAttribute('content')
  }

  return ''
}
