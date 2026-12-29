from typing import Any
from django.conf import settings
from django.template.loader import render_to_string
from django.core.mail import EmailMultiAlternatives
from django.utils import translation
from django.utils.translation import gettext as _, gettext_noop
from dashboard.models import (
    Communication,
)
from dashboard.util.calendar import appointment_ics, calendar_context


def message_url(appointment_uuid) -> str:
    """Appointment message view URL

    The public link uses the appointment's random UUID, not its sequential
    id, so links can't be guessed.

    Args:
        appointment_uuid (UUID): the appointment uuid

    Returns:
        str: the URL
    """
    return '{}/dashboard/appointment/message/{}'.format(
        settings.CONSOLE_APP_URL, appointment_uuid)


def cancel_url(appointment_uuid) -> str:
    """Appointment cancellation view URL

    Args:
        appointment_uuid (UUID): the appointment uuid

    Returns:
        str: the URL
    """
    return '{}/dashboard/appointment/cancel/{}'.format(
        settings.CONSOLE_APP_URL, appointment_uuid)


def send_appointment_reminder(
    appointment_url: str,
    datetime: str,
    time_left: str,
    client_name: str,
    client_email_address: str,
    client_phone_number: str,
    message_url: str,
    cancel_url: str,
    email_subject: str = gettext_noop('QuickHellou - Appointment Reminder'),
    email_template: str = 'dashboard/email/appointments/reminders/reminder',
    appointment: Communication = None,
    language: str = None,
):
    """Sends appointment reminder, in the language the visitor booked in.

    Args:
        appointment_url (str): the appointment URL
        datetime (str): the start datetime 
        time_left (str): time left to start
        client_name (str): the customer name
        client_email_address (str): the customer email address
        client_phone_number (str): the customer phone number
        message_url (str): the message URL
        cancel_url (str): the cancel URL
        email_template (str): the email template file path name
        appointment (Communication): adds "Add to calendar" links
    """
    recipients: list[str] = [client_email_address]

    console_app_url: str = settings.CONSOLE_APP_URL
    email_params: dict = {
        'appointment_url': appointment_url,
        # the templates show the call link as videochat_url
        'videochat_url': appointment_url,
        'datetime': datetime,
        'time_left': time_left,
        'name': client_name,
        'email': client_email_address,
        'phone_number': client_phone_number,
        'console_app_url': console_app_url,
        'message_url': message_url,
        'cancel_url': cancel_url,
    }
    if appointment is not None:
        email_params.update(calendar_context(appointment))

    send_email_notification(
        email_subject,
        recipients,
        email_params,
        '{}.txt'.format(email_template),
        '{}.html'.format(email_template),
        language=language if language is not None else appointment_language(appointment),
    )


def send_one_day_appointment_reminder(
    appointment_url: str,
    datetime: str,
    time_left: str,
    client_name: str,
    client_email_address: str,
    client_phone_number: str,
    message_url: str,
    cancel_url: str,
    appointment: Communication = None,
):
    return send_appointment_reminder(
        appointment_url,
        datetime,
        time_left,
        client_name,
        client_email_address,
        client_phone_number,
        message_url,
        cancel_url,
        gettext_noop('QuickHellou - One day to your appointment left'),
        'dashboard/email/appointments/reminders/one-day',
        appointment,
    )


def send_one_hour_appointment_reminder(
    appointment_url: str,
    datetime: str,
    time_left: str,
    client_name: str,
    client_email_address: str,
    client_phone_number: str,
    message_url: str,
    cancel_url: str,
    appointment: Communication = None,
):
    return send_appointment_reminder(
        appointment_url,
        datetime,
        time_left,
        client_name,
        client_email_address,
        client_phone_number,
        message_url,
        cancel_url,
        gettext_noop('QuickHellou - One hour to your appointment left'),
        'dashboard/email/appointments/reminders/one-hour',
        appointment,
    )


def send_appointment_message(
    appointment_url: str,
    client_name: str,
    client_email_address: str,
    client_phone_number: str,
    client_message: str,
):
    subject: str = gettext_noop('QuickHellou - Appointment Message')
    recipients: list[str] = [settings.ADMIN_EMAIL]

    console_app_url: str = settings.CONSOLE_APP_URL
    email_params: dict = {
        'appointment_url': appointment_url,
        'name': client_name,
        'email': client_email_address,
        'phone_number': client_phone_number,
        'message': client_message,
        'console_app_url': console_app_url,
    }

    # send message notification to admin
    send_email_notification(
        subject,
        recipients,
        email_params,
        'dashboard/email/appointments/message-admin.txt',
        'dashboard/email/appointments/message-admin.html'
    )


def send_activation_appointment_notifications(
    status: int,
    client_name: str,
    client_email_address: str,
    client_message: str,
    datetime: str,
    videochat_url: str,
    message_url: str,
    cancel_url: str,
    appointment: Communication = None,
) -> int:
    if status == Communication.STATUS_OPEN:
        send_accept_appointment_notifications(
            client_name,
            client_email_address,
            client_message,
            datetime,
            videochat_url,
            message_url,
            cancel_url,
            appointment,
        )

    if status == Communication.STATUS_REJECTED:
        send_reject_appointment_notifications(
            client_name,
            client_email_address,
            client_message,
            datetime,
            videochat_url,
            message_url,
            cancel_url,
            appointment,
        )


def send_accept_appointment_notifications(
    client_name: str,
    client_email_address: str,
    client_message: str,
    datetime: str,
    videochat_url: str,
    message_url: str,
    cancel_url: str,
    appointment: Communication = None,
) -> int:
    """Sends accept appointment notifications; with the appointment, the
    customer's email carries a calendar invite (invite.ics) and links.

    Args:
        client_name (str): the customer name
        client_email_address (str): the customer email address
        client_message (str): the customer message
        datetime (str): the start datetime
        videochat_url (str): the videochat URL
        message_url (str): the message URL
        cancel_url (str): the cancel URL

    Returns:
        int: 1 if success
    """
    subject: str = gettext_noop('QuickHellou - Appointment Accepted')
    recipients: list[str] = [settings.ADMIN_EMAIL]
    attachments: list = []

    console_app_url: str = settings.CONSOLE_APP_URL
    email_params: dict = {
        'name': client_name,
        'email': client_email_address,
        'message': client_message,
        'datetime': datetime,
        'videochat_url': videochat_url,
        'console_app_url': console_app_url,
        'message_url': message_url,
        'cancel_url': cancel_url,
    }
    if appointment is not None:
        email_params.update(calendar_context(appointment))
        attachments = [('invite.ics', appointment_ics(appointment), 'text/calendar; method=PUBLISH')]

    # send message notification to admin
    send_email_notification(
        subject,
        recipients,
        email_params,
        'dashboard/email/appointments/accept-appointment-admin.txt',
        'dashboard/email/appointments/accept-appointment-admin.html'
    )

    # send message notification to client
    if settings.FAKE_EMAIL_DOMAIN not in client_email_address:
        recipients = [client_email_address]

    return send_email_notification(
        subject,
        recipients,
        email_params,
        'dashboard/email/appointments/accept-appointment-client.txt',
        'dashboard/email/appointments/accept-appointment-client.html',
        attachments,
        language=appointment_language(appointment),
    )


def send_reject_appointment_notifications(
    client_name: str,
    client_email_address: str,
    client_message: str,
    datetime: str,
    videochat_url: str,
    message_url: str,
    cancel_url: str,
    appointment: Communication = None,
) -> int:
    """Sends reject appointment notification.

    Args:
        client_name (str): the customer name
        client_email_address (str): the customer email address
        client_message (str): the customer message
        datetime (str): the start datetime
        videochat_url (str): the videochat URL

    Returns:
        int: 1 if success
    """
    subject: str = gettext_noop('QuickHellou - Appointment Rejected')
    recipients: list[str] = [settings.ADMIN_EMAIL]

    console_app_url: str = settings.CONSOLE_APP_URL
    email_params: dict = {
        'name': client_name,
        'email': client_email_address,
        'message': client_message,
        'datetime': datetime,
        'videochat_url': videochat_url,
        'console_app_url': console_app_url,
        'message_url': message_url,
        'cancel_url': cancel_url,
    }

    # send message notification to admin
    send_email_notification(
        subject,
        recipients,
        email_params,
        'dashboard/email/appointments/reject-appointment-admin.txt',
        'dashboard/email/appointments/reject-appointment-admin.html'
    )

    # send message notification to client
    if settings.FAKE_EMAIL_DOMAIN not in client_email_address:
        recipients = [client_email_address]

    return send_email_notification(
        subject,
        recipients,
        email_params,
        'dashboard/email/appointments/reject-appointment-client.txt',
        'dashboard/email/appointments/reject-appointment-client.html',
        language=appointment_language(appointment),
    )


def send_create_appointment_notifications(
    client_name: str,
    client_email_address: str,
    client_phone_number: str,
    client_message: str,
    datetime: str,
    message_url: str,
    cancel_url: str,
    language: str = '',
) -> int:
    # Send message
    subject: str = gettext_noop('QuickHellou - New Appointment')
    recipients: list[str] = [settings.ADMIN_EMAIL]
    # If email address is empty prevent sending email
    console_app_url: str = settings.CONSOLE_APP_URL
    email_params: dict = {
        'name': client_name,
        'email': client_email_address,
        'phone': client_phone_number,
        'message': client_message,
        'datetime': datetime,
        'console_app_url': console_app_url,
        'message_url': message_url,
        'cancel_url': cancel_url,
    }
    # Send message notification to admin
    send_email_notification(
        subject,
        recipients,
        email_params,
        'dashboard/email/appointments/create-appointment-admin.txt',
        'dashboard/email/appointments/create-appointment-admin.html'
    )

    # Send message notification to client
    if settings.FAKE_EMAIL_DOMAIN not in client_email_address:
        recipients = [client_email_address]

    return send_email_notification(
        subject,
        recipients,
        email_params,
        'dashboard/email/appointments/create-appointment-client.txt',
        'dashboard/email/appointments/create-appointment-client.html',
        language=language,
    )


def appointment_language(appointment: Communication = None) -> str:
    """The language the visitor booked |appointment| in ('' if unknown)."""
    return getattr(appointment, 'language', '') or ''


def send_email_notification(
    subject,
    recipients: list,
    email_params: dict[str, Any],
    text_template_url: str,
    html_template_url: str,
    attachments: list = None,
    language: str = None,
) -> int:
    """
    Sends email notification.

    Args:
        subject (str or callable): the email subject, an English msgid
            (gettext_noop) translated here, or a function returning the
            translated subject (called in |language|)
        recipients (list): the recipient list 
        email_params (dict[str, Any]): the email params
        text_template_url (str): the text template URL
        html_template_url (str): the HTML template URL
        attachments (list): (filename, content, mimetype) tuples
        language (str): the recipient's language; empty: LANGUAGE_CODE

    Returns:
        int: success
    """
    codes = {code for code, _name in settings.LANGUAGES}
    language = language if language in codes else settings.LANGUAGE_CODE
    with translation.override(language):
        subject_text: str = subject() if callable(subject) else _(subject)
        message_plain: str = render_to_string(text_template_url, email_params)
        message_html: str = render_to_string(html_template_url, email_params)
    message = EmailMultiAlternatives(subject_text, message_plain, settings.ADMIN_EMAIL, recipients)
    message.extra_headers['Content-Language'] = language
    message.attach_alternative(message_html, 'text/html')
    for filename, content, mimetype in attachments or ():
        message.attach(filename, content, mimetype)
    return message.send()
