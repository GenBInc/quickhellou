import { HTMLComponent } from "../../../../com/genb/base/components/HtmlComponent";
import { ShareScreenEvent } from "../model/ShareScreenEvent";
import { t } from '../../i18n/I18n'

/**
 * The "Share Screen" buttons of the call page: the icon in the call bar and the
 * labelled button in the footer, next to "Send invitation". All of them start
 * and stop the same share and show the same state.
 */
export class ScreenShareButtonComponent extends HTMLComponent {

  /** True while a click starts sharing; false while it stops it. */
  private isSharingEnabled: boolean = false;

  /** Every share button on the page (the first is this component's element). */
  private buttons(): HTMLElement[] {
    const found: HTMLElement[] = Array.prototype.slice.call(
      document.querySelectorAll(".button--share-screen")
    );
    return found.length > 0 ? found : [this.element];
  }

  /** Initializes the component. */
  init() {
    this.buttons().forEach((button: HTMLElement) => {
      button.addEventListener("click", () => {
        this.dispatchScreenSharingEvent();
      });
    });
  }

  /** Starts or stops sharing, by the current state. */
  private dispatchScreenSharingEvent() {
    if (this.isSharingEnabled) {
      this.dispatchEvent(ShareScreenEvent.START_SHARING);
      this.setStopSharingLabel();
    } else {
      this.dispatchEvent(ShareScreenEvent.STOP_SHARING);
      this.setStartSharingLabel();
    }
  }

  /** Follows the local video: the screen (true) or the camera (false). */
  public toggleScreenSharingWithFlag(isSharingEnabled: boolean) {
    if (this.isSharingEnabled) {
      this.setStopSharingLabel();
    } else {
      this.setStartSharingLabel();
    }
    this.isSharingEnabled = !isSharingEnabled;
  }

  /** Shows the buttons, ready to start sharing. */
  public enableSharingState() {
    this.isSharingEnabled = true;
    this.enable();
    this.setStartSharingLabel();
  }

  /** Hides the buttons (no call, or a browser that cannot share). */
  public disableSharingState() {
    this.isSharingEnabled = false;
    this.disable();
    this.setStopSharingLabel();
  }

  public enable() {
    super.enable();
    this.buttons().forEach((b: HTMLElement) => b.classList.remove("js-disabled"));
  }

  public disable() {
    super.disable();
    this.buttons().forEach((b: HTMLElement) => b.classList.add("js-disabled"));
  }

  public setIsEnabled(isEnabled: boolean) {
    super.setIsEnabled(isEnabled);
    this.buttons().forEach((b: HTMLElement) => b.classList.toggle("js-disabled", !isEnabled));
  }

  /** Ignores clicks while a share is being set up. */
  public lock() {
    this.buttons().forEach((b: HTMLElement) => b.classList.add("js-locked"));
  }

  /** Accepts clicks again. */
  public unlock() {
    this.buttons().forEach((b: HTMLElement) => b.classList.remove("js-locked"));
  }

  /** Label and look for "not sharing". */
  public setStartSharingLabel() {
    this.setLabel(t("Share Screen"), false);
  }

  /** Label and look for "sharing". */
  private setStopSharingLabel() {
    this.setLabel(t("Stop Sharing"), true);
  }

  private setLabel(text: string, isActive: boolean) {
    this.buttons().forEach((button: HTMLElement) => {
      button.classList.toggle("js-active", isActive);
      const label: Element | null = button.querySelector(".button--share-screen__label");
      if (label) {
        label.textContent = text;
      }
      if (button.hasAttribute("aria-label")) {
        button.setAttribute("aria-label", text);
      }
    });
  }
}
