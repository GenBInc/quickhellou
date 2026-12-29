import { HTMLComponent } from "../genb/base/components/HtmlComponent";
import { HTMLUtils } from "../genb/base/utils/HTMLUtils";
import { StringUtils } from "../genb/base/utils/StringUtils";
import { preloadOnFocus, recaptchaToken } from "./Recaptcha";

const REQUEST_TIMEOUT_MS: number = 30000;

/**
 * Send invitation view component.
 *
 * @export
 * @class InvitationView
 * @extends {HTMLComponent}
 */
export class InvitationView extends HTMLComponent {
  private sendInvitationForm: HTMLFormElement;
  private sending: boolean = false;

  /**
   * Creates an instance of InvitationView.
   *
   * @param {HTMLElement} element
   * @memberof InvitationView
   */
  constructor(element: HTMLElement) {
    super(element);

    this.sendInvitationForm = this.findElement(
      ".send-invitation-form"
    ) as HTMLFormElement;
    this.addFormEvents();
  }

  /**
   * Adds event to the send invitaion form.
   *
   * @private
   * @memberof InvitationView
   */
  private addFormEvents(): void {
    preloadOnFocus(this.sendInvitationForm);
    this.sendInvitationForm.addEventListener("submit", async (event: Event): Promise<void> => {
      event.preventDefault();

      const emailInput: HTMLInputElement = HTMLUtils.get(
        ".send-invitation__email"
      ) as HTMLInputElement;
      const email: string = emailInput.value;

      const messageInput: HTMLElement = HTMLUtils.get(
        ".send-invitation__message-editable"
      );
      const message: string = messageInput.innerHTML;

      const messageErrorMessageElement: HTMLElement = HTMLUtils.get(
        ".send-invitation__error--message"
      );
      messageErrorMessageElement.classList.add("hidden");

      const emailErrorMessageElement: HTMLElement = HTMLUtils.get(
        ".send-invitation__error--email"
      );
      emailErrorMessageElement.classList.add("hidden");

      if (StringUtils.isNotEmpty(email) && StringUtils.isNotEmpty(message)) {
        if (this.sending) {
          return;
        }
        this.setSending(true);
        const formData: FormData = new FormData();
        formData.append("email", email);
        formData.append("subject", "Quick Hellou - Invitation");
        formData.append("message", message.trim());
        formData.append("dateTime", StringUtils.EMPTY);
        formData.append("attachCalendar", StringUtils.FALSE);
        formData.append("recaptcha_token", await recaptchaToken("invitation"));

        const request: XMLHttpRequest = new XMLHttpRequest();
        request.open("POST", "/sendinvitation");
        const csrf: HTMLMetaElement | null = document.querySelector("meta[name=csrf-token]");
        if (csrf && csrf.content) {
          request.setRequestHeader("X-CSRFToken", csrf.content);
        }
        request.timeout = REQUEST_TIMEOUT_MS;
        request.addEventListener("load", (): void => {
          const ok: boolean = request.status >= 200 && request.status < 300;
          // Django's own error pages are HTML: show the generic message then.
          const plain: boolean = (request.getResponseHeader("Content-Type") || "").indexOf("text/plain") === 0;
          this.showResult(ok || plain ? request.responseText : this.failureText(), !ok);
        });
        const fail = (): void => this.showResult(this.failureText(), true);
        request.addEventListener("error", fail);
        request.addEventListener("timeout", fail);
        request.addEventListener("abort", fail);
        request.send(formData);
      } else {
        if (StringUtils.isEmpty(message)) {
          messageErrorMessageElement.classList.remove("hidden");
        }

        if (StringUtils.isEmpty(email) || !StringUtils.isEmailValid(email)) {
          emailErrorMessageElement.classList.remove("hidden");
        }
      }
    });
  }

  private failureText(): string {
    return this.sendInvitationForm.dataset.error || "The invitation could not be sent.";
  }

  private setSending(sending: boolean): void {
    this.sending = sending;
    const button: HTMLButtonElement | null =
      this.sendInvitationForm.querySelector(".send-invitation__send-button");
    if (button) {
      button.disabled = sending;
      button.classList.toggle("js-sending", sending);
    }
  }

  /** Replaces the form with |text|; the Ok button brings the form back. */
  private showResult(text: string, error: boolean): void {
    this.setSending(false);
    HTMLUtils.get(".send-invitation__body").classList.add("hidden");
    HTMLUtils.get(".send-invitation__result").classList.remove("hidden");
    const messageElement: HTMLElement = HTMLUtils.get(".send-invitation__result-message");
    messageElement.classList.toggle("js-error", error);
    messageElement.textContent = text;
  }
}
