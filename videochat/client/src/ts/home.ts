import '../scss/home.scss'

import { Log } from './com/genb/base/utils/Log'
import { HTMLUtils } from './com/genb/base/utils/HTMLUtils'
import { Analytics } from './com/quickhellou/Analytics'
import { LanguageSwitcher } from './com/quickhellou/i18n/LanguageSwitcher'
import { Headline } from './com/quickhellou/home/Headline'
import { HomeController } from './com/quickhellou/home/controller/HomeController'
import { ScrollReveal } from './com/quickhellou/home/ScrollReveal'
import { WhatsNew } from './com/quickhellou/home/WhatsNew'

// Landing page (home_template.html). The bundle is deferred: the document is
// parsed when this runs.
Analytics.start()
LanguageSwitcher.init()
WhatsNew.init()
Headline.init()
ScrollReveal.init()

try {
  window.addEventListener('load', (): void => {
    const homeController: HomeController = new HomeController()
    homeController.init()
    const loader: HTMLElement = HTMLUtils.get('div.loader')
    loader.remove()
    HTMLUtils.get('div.main').classList.add('js-visible')
    ScrollReveal.start()
  })
} catch (error) {
  Log.warn(error)
}
