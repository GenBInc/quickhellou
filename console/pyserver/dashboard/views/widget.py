import json
from datetime import (
    datetime,
    timedelta,
)
import re
import hashlib
from django.templatetags.static import static
from django.views.decorators.http import (
    require_POST,
)
from django.http import (
    HttpRequest,
    HttpResponse,
    HttpResponseBadRequest,
)
from django.utils import timezone, translation
from django.contrib import messages
from django.utils.translation import gettext as _
from django.core.mail import send_mail
from django.http import Http404
from django.shortcuts import get_object_or_404, render
from django.template.loader import render_to_string
from django.views.decorators.clickjacking import xframe_options_exempt
from django.views.decorators.csrf import csrf_exempt
from django.conf import settings
from django_ratelimit.decorators import ratelimit
from accounts.backends import is_console_operator
from common import recaptcha
from dashboard.ratelimit import client_ip
from accounts.models import (
    Profile,
    User,
)
from dashboard.util.embed import widget_frame_ancestors
from dashboard.util.time import (
    TIME_FORMAT,
    DATETIME_FORMAT,
    format_day_with_ordinal,
    collect_weekly_hours,
    filter_upcoming_hours,
    filter_available_hours,
    set_timezone,
    BLOCKING_STATUSES,
)
from dashboard.emails import send_email_notification
from dashboard.forms import (
    WidgetScheduleForm,
    WidgetActiveUserForm,
    ContactInformationForm,
    SlotTaken,
)
from dashboard.models import (
    Communication,
    CommunicationSession,
    Widget,
    WidgetTemplate,
)


def widget_snippet(widget: Widget) -> str:
    """The install code customers paste into their site."""
    return '<script src="{}/dashboard/widget/{}.js" async></script>'.format(
        settings.CONSOLE_APP_URL, widget.uuid)


def widget_loader_code(widget: Widget) -> str:
    """The loader script (templates/embed/loader.js) for |widget|: it adds the
    widget's iframe to the customer's page and resizes it on request."""
    console = settings.CONSOLE_APP_URL.rstrip('/')
    config = {
        'frame': '{}/dashboard/widget_content/{}'.format(console, widget.id),
        # Hashed name: browsers fetch a new stylesheet after a deploy.
        'css': console + static('css/widget_embed.css'),
        'origin': console,
    }
    # JSON is valid JavaScript; escaping < keeps it from closing a script tag.
    return render_to_string('embed/loader.js', {
        'config': json.dumps(config).replace('<', '\\u003c')})


def _loader_response(widget: Widget) -> HttpResponse:
    response = HttpResponse(widget_loader_code(widget),
                            content_type='application/javascript; charset=utf-8')
    response['Cache-Control'] = 'public, max-age=300'
    return response


def widget_loader(request: HttpRequest, widget_uuid) -> HttpResponse:
    """The script the install code loads."""
    return _loader_response(get_object_or_404(Widget, uuid=widget_uuid, active=True))


def widget_content_script_file(
    request: HttpRequest,
    widget_id: int
) -> HttpResponse:
    """The script URL of install codes from before the loader: same loader."""
    return _loader_response(get_object_or_404(Widget, id=widget_id, active=True))


widget_embed_script_file = widget_content_script_file


@csrf_exempt
@require_POST
def widget_calendar_view(
    request: HttpRequest,
    widget_id: int,
) -> HttpResponse:
    """Widget calendar page view.

    Args:
        request (HttpRequest): the HTTP request
        widget_id (int): the widget id

    Returns:
        HttpResponse: the HTTP response
    """
    # Activate front user timezone
    user_timezone: str = request.POST.get('timezone')
    set_timezone(user_timezone)

    widget: Widget = get_object_or_404(Widget, id=widget_id)
    if not widget:
        raise Http404

    user: User = widget.last_editor
    if user is None:
        return render(request, 'embed/widget/scheduler_calendar.html', {
            'pages': [],
        })

    working_hours: dict[str, list[str]] = collect_weekly_hours(user)

    appointments: list[Communication] = list(Communication.objects.filter(
        client_board=user.client_board,
        status__in=BLOCKING_STATUSES,
        datetime__gte=timezone.now(),
    ))

    pages: list[dict] = []
    for week in range(0, 4):
        start_date = datetime.today() + timedelta(days=7*week)
        date_list: list = [start_date + timedelta(days=x) for x in range(7)]
        days: list[dict] = []
        dates: list[datetime] = []
        for index, date in enumerate(date_list):
            all_working_hours: list = working_hours.get(date.strftime('%w'))
            # Collect only upcoming dates
            daily_working_hours: list = filter_upcoming_hours(
                user, date, all_working_hours)

            # Collect only available dates (not yet scheduled)
            available_working_hours: list = filter_available_hours(
                user, date, appointments, daily_working_hours
            )

            day: dict = {
                'info': '',
                'date': date.strftime('%Y-%m-%d'),
                'datetime': date,
                'day_name': date.strftime('%A'),
                'month_date': date.strftime('%b %d'),
                'time': available_working_hours
            }
            dates.append(date.strptime(date.strftime('%B %Y'), '%B %Y'))
            days.append(day)

        months: list = []
        for index, month_date in enumerate(list(set(dates))):
            months.append({
                'index': index,
                'month': month_date.strftime('%B'),
                'year': month_date.strftime('%Y')
            })

        page: dict = {
            'months': months,
            'days': days
        }
        pages.append(page)

    return render(request, 'embed/widget/scheduler_calendar.html', {
        'pages': pages,
    })


class DatePayload():
    """Formatted date properties model
    """

    datetime: str
    day: str
    hour: str
    day_ordinal: str
    month: str
    year: str

    def __init__(
        self,
        date: datetime,
    ) -> None:
        """Constructor

        Args:
            date (datetime): the date
        """
        self.datetime = date.strftime(DATETIME_FORMAT)
        self.day = date.strftime('%A')
        self.hour = date.strftime(TIME_FORMAT)
        self.day_ordinal = format_day_with_ordinal(date)
        self.month = date.strftime('%B')
        self.year = date.strftime('%Y')


def parse_selected_date(value: str):
    """The slot the visitor picked, or None if |value| isn't one."""
    if not value or len(value) > 32:
        return None
    try:
        return datetime.strptime(value, DATETIME_FORMAT)
    except ValueError:
        return None


@csrf_exempt
@require_POST
def add_widget_contact_form_view(
    request: HttpRequest,
    widget_id: int,
) -> HttpResponse:
    """Add widget contact form view.

    Args:
        request (HttpRequest): the HTTP request
        widget_id (int): the widget id

    Returns:
        HttpResponse: the HTTP response
    """
    widget: Widget = get_object_or_404(Widget, id=widget_id)
    if not widget:
        raise Http404

    date: datetime = parse_selected_date(request.POST.get('datetime'))
    if date is None:
        return HttpResponseBadRequest('Invalid date.')
    date_payload: DatePayload = DatePayload(date)
    widget_template: WidgetTemplate = widget.template
    return render(request, 'embed/widget/contact_information_form.html', {
        'date': date_payload,
        'form': ContactInformationForm(),
        'background_color': widget_template.background_color,
    })


@csrf_exempt
@require_POST
@ratelimit(key='ip', rate='5/h', method='POST', block=True)
def edit_widget_contact_form_view(
    request: HttpRequest,
    widget_id: int,
) -> HttpResponse:
    """Edit widget contact form view.

    Args:
        request (HttpRequest): the HTTP request
        widget_id (int): the widget id

    Returns:
        HttpResponse: the HTTP response
    """
    widget: Widget = get_object_or_404(Widget, id=widget_id)
    if not widget:
        raise Http404

    widget_template: WidgetTemplate = widget.template

    form: ContactInformationForm = ContactInformationForm(request.POST, widget=widget)

    # Create date payload
    date: datetime = parse_selected_date(form.data.get('datetime'))
    if date is None:
        return HttpResponseBadRequest('Invalid date.')
    date_payload: DatePayload = DatePayload(date)

    if form.is_valid() and not recaptcha.verify(request, 'booking', client_ip(request)):
        form.add_error(None, _('We could not confirm that you are not a robot. Please try again.'))

    if form.is_valid():
        # Create appointment
        try:
            email_sent: bool = form.create_appointment(widget)
        except SlotTaken:
            form.add_error(None, 'This time has just been booked. Please choose another one.')
            return render(request, 'embed/widget/contact_information_form.html', {
                'date': date_payload,
                'form': form,
                'background_color': widget_template.background_color,
            })

        # If apppointments is created and email are sent, render complete view
        if email_sent:
            return render(request, 'embed/widget/contact_information_form_complete.html', {
                'date': date_payload,
                'background_color': widget_template.background_color,
            })

        # If there was an issue with email services, add error message
        if not email_sent:
            messages.error(
                request, _('An error with sending emails has occured.'))

    return render(request, 'embed/widget/contact_information_form.html', {
        'date': date_payload,
        'form': form,
        'background_color': widget_template.background_color,
    })


@csrf_exempt
def install(
    request: HttpRequest,
    widget_id: int,
    domain: str,
    uuid: str
) -> HttpResponse:
    widget: Widget = get_object_or_404(Widget, id=widget_id, uuid=uuid)

    if not widget:
        raise Http404

    domain_match = domain in widget.url
    if widget is not None and not domain_match:
        result = "Widget not installed. Incorrect domain."
        status = "failure"
    if widget is not None and domain_match and widget.is_installed:
        result = "Widget already installed."
        status = "ok"
    if widget is not None and domain_match and not widget.is_installed:
        widget.is_installed = True
        widget.save()
        result = "Widget installed."
        status = "ok"

    return render(request, 'embed/install.html', {'status': status, 'result': result})


def active_operator_init_form(
    request: HttpRequest
) -> HttpResponse:
    return render(request, 'embed/active_operator_init_form.html', {})


def inactive_operator_init_form(
    request: HttpRequest
) -> HttpResponse:
    return render(request, 'embed/inactive_operator_init_form.html', {})


@xframe_options_exempt
def widget_content_view(
    request: HttpRequest,
    widget_id: int,
) -> HttpResponse:
    """Widget content view that is rendered within the iframe on the
    customer's site: only that site (and the console) may frame it.

    Args:
        request (HttpRequest): the HTTP request
        widget_id (int): the widget id

    Returns:
        HttpResponse: the HTTP response
    """
    widget: Widget = get_object_or_404(Widget, id=widget_id)
    widget_template: WidgetTemplate = widget.template
    template_params: dict = app_params() | {
        'widget_id': widget.id,
        'uuid': str(widget.uuid),
        'background_color': widget_template.background_color,
        'icon': widget_template.icon}
    response = render(request, 'embed/widget_content.html', template_params)
    # The customer's site may frame this page (console/security_headers.py).
    response.csp_frame_ancestors = widget_frame_ancestors(widget)
    return response


def widget_embed_view(
    request: HttpRequest,
    widget_id: int,
    hostname: str,
    uuid: str
) -> HttpResponse:
    widget = get_object_or_404(Widget, id=widget_id, uuid=uuid)

    if not widget:
        raise Http404

    domain_match = hostname == widget.url
    if widget is not None and domain_match and not widget.is_installed:
        widget.is_installed = True
        widget.save()

    if (widget.is_installed):
        return render(request, 'embed/widget.html', {'widget': widget})
    else:
        return render(request, 'embed/widget.html', {'widget': None})


@csrf_exempt
@ratelimit(key='ip', rate='10/h', method='POST', block=True)
def widget_active_operator(
    request: HttpRequest,
    widget_id: int,
    hostname: str,
    uuid: str
) -> HttpResponse:
    widget = get_object_or_404(Widget, id=widget_id, uuid=uuid)

    if not widget:
        raise Http404

    domain_match = hostname == widget.url

    status = ''
    user_id = None

    if widget is not None and domain_match and not widget.is_installed:
        widget.is_installed = True
        widget.save()

    if request.method == 'POST':
        form = WidgetActiveUserForm(request.POST)
        if form.is_valid() and recaptcha.verify(request, 'video_chat', client_ip(request)):
            clientName = form.cleaned_data['name']
            clientEmailOrPhone = form.cleaned_data['email_or_phone']

            clientEmail = ''
            clientPhone = ''

            if '@' in clientEmailOrPhone:
                clientEmail = clientEmailOrPhone
            else:
                clientEmail = '{0}@{1}'.format(hashlib.md5(str(datetime.now()).encode('utf-8')).hexdigest(),
                                               settings.FAKE_EMAIL_DOMAIN)

            phone_regex = re.compile(
                '^[\+]?[(]?[0-9]{3}[)]?[-\s\.]?[0-9]{3}[-\s\.]?[0-9]{3,6}$')
            if phone_regex.match(clientEmailOrPhone):
                clientPhone = clientEmailOrPhone
            # create or update user
            try:
                client_user = User.objects.get(email=clientEmail)
            except Exception as e:
                client_user = User.objects.create(
                    email=clientEmail, client_board=widget.client_board)
                client_user.save()
            user_id = client_user.id
            # create user profile
            try:
                profile = Profile.objects.get(user=client_user)
            except:
                profile = Profile.objects.create(user=client_user)
                profile.full_name = clientName
                profile.phone = clientPhone
                profile.save()

            # update profile data; never let a visitor rename an operator
            if not is_console_operator(client_user):
                profile.full_name = form.cleaned_data['name']
                profile.save()

            status = 'ok'
            # set success message
            form = WidgetActiveUserForm()
    else:
        form = WidgetActiveUserForm()
    return render(request, 'embed/active_operator_form_response.html', {
        'widget': widget,
        'form': form,
        'status': status,
        'user_id': user_id,
        'hostname': hostname})


@csrf_exempt
@ratelimit(key='ip', rate='5/h', method='POST', block=True)
def widget_schedule_view(
    request: HttpRequest,
    widget_id: int,
    hostname: str,
    uuid: str
) -> HttpResponse:
    widget: Widget = get_object_or_404(Widget, id=widget_id, uuid=uuid)

    if not widget:
        raise Http404

    domain_match: bool = hostname == widget.url

    user_id: int = None

    if widget is not None and domain_match and not widget.is_installed:
        widget.is_installed = True
        widget.save()

    if request.method == 'POST':
        form = WidgetScheduleForm(request.POST)
        if form.is_valid() and recaptcha.verify(request, 'schedule', client_ip(request)):
            client_name = form.cleaned_data['name']
            email_address = form.cleaned_data['email_address']
            phone_number: str = form.cleaned_data['phone_number']
            datetime: str = form.cleaned_data['datetime']

            clientEmail = ''
            clientPhone = ''

            # get or create user
            try:
                client_user: User = User.objects.get(email=email_address)
            except:
                client_user: User = User.objects.create(
                    email=email_address, client_board=widget.client_board)
                client_user.save()
            user_id: int = client_user.id
            # get or create user profile
            try:
                profile: Profile = Profile.objects.get(user=client_user)
            except:
                profile: Profile = Profile.objects.create(user=client_user)
                profile.phone = phone_number

            if not is_console_operator(client_user):
                profile.full_name = client_name
            profile.save()

            # get or create communication
            try:
                communication = Communication.objects.get(caller=client_user)
                communication.status = 2
            except:
                communication = Communication.objects.create(caller=client_user, caller_name=client_name,
                                                             client_board=widget.client_board, status=2, widget=widget,
                                                             language=translation.get_language() or '')
            communication.save()

            # TODO: check what is clientMessage and clientName
            clientMessage = '__clientMessage__'
            clientName = '__clientName__'

            # create communication session
            session: CommunicationSession = CommunicationSession.objects.create_message(
                communication=communication, attendant=client_user, message=clientMessage, type=2)

            # send message
            subject = 'QuickHellou - Message'
            recipients = [settings.ADMIN_EMAIL]
            # if email address is empty prevent sending email
            console_app_url: str = settings.CONSOLE_APP_URL
            email_params: dict = {
                'name': clientName, 'email': clientEmail, 'phone': clientPhone, 'message': clientMessage, 'console_app_url': console_app_url}
            try:
                # send message notification to admin
                send_email_notification(subject, recipients, email_params,
                                        'dashboard/email/widget-message-admin.txt', 'dashboard/email/widget-message-admin.html')

                # send message notification to client
                if settings.FAKE_EMAIL_DOMAIN not in clientEmail:
                    recipients = [clientEmail]
                    send_email_notification(
                        subject, recipients, email_params, 'dashboard/email/widget-message-client.txt', 'dashboard/email/widget-message-client.html')
                messages.success(
                    request, _("Thank You!"))
                messages.success(
                    request, _("Message sent successfully."))
            except Exception as e:
                messages.error(request, _("Error sending email."))
                messages.error(request, _("Please try again later."))
            # set success message
            form = WidgetScheduleForm()
    else:
        form = WidgetScheduleForm()
    return render(request, 'embed/widget_form_response.html', {
        'widget': widget,
        'form': form,
        'user_id': user_id,
        'hostname': hostname})


def app_params() -> dict[str]:
    """Application settings object.

    Returns:
        dict[str]: the applcaition settings
    """
    return {
        'video_app_url': settings.VIDEOCHAT_APP_URL,
        'console_app_url': settings.CONSOLE_APP_URL,
        'ws_service_url': settings.WEB_SERVICE_URL,
    }
