import logging
import os
import sys
from datetime import datetime, timedelta, timezone as dt_timezone

from django.conf import settings
from django.utils import timezone, translation
from apscheduler.schedulers.background import BackgroundScheduler

from accounts.models import User
from dashboard.util.time import (
    DATETIME_FORMAT,
    time_left_verbose,
)
from dashboard.models import Communication
from dashboard.emails import (
    message_url,
    cancel_url,
    send_one_day_appointment_reminder,
    send_one_hour_appointment_reminder,
)

logger = logging.getLogger(__name__)

# The job runs often enough that each reminder window below is always hit:
# a window must be longer than the interval.
REMINDERS_INTERVAL_MINUTES = 5
# Reminders go out when the time left to the appointment enters a window.
ONE_DAY_WINDOW = (timedelta(hours=23), timedelta(hours=24))
ONE_HOUR_WINDOW = (timedelta(0), timedelta(hours=1))

# manage.py commands load the apps too; only servers run the scheduler.
SERVER_COMMANDS = ('runserver',)


def should_run_scheduler(argv=None, environ=None) -> bool:
    """True in gunicorn (or runserver's serving process), False in manage.py
    commands such as migrate, which also start the apps. RUN_SCHEDULER=0
    turns it off, for example in all but one container."""
    argv = sys.argv if argv is None else argv
    environ = os.environ if environ is None else environ
    if environ.get('RUN_SCHEDULER', '1') == '0':
        return False
    if argv and os.path.basename(argv[0]) == 'manage.py':
        if len(argv) < 2 or argv[1] not in SERVER_COMMANDS:
            return False
        # runserver's autoreloader parent process only watches files.
        if environ.get('RUN_MAIN') != 'true' and '--noreload' not in argv:
            return False
    return True


def setup_reminders_job():
    """Starts the reminders job in server processes.

    Every gunicorn worker starts one; send_reminders() claims each reminder
    in the database before sending it, so none goes out twice.
    """
    if not should_run_scheduler():
        return
    scheduler = BackgroundScheduler()
    scheduler.add_job(send_reminders, 'interval', minutes=REMINDERS_INTERVAL_MINUTES)
    # Live calls nobody polls any more (visitor and operators gone) still
    # end as missed, and their missed call email goes out.
    scheduler.add_job(expire_live_calls, 'interval', minutes=1)
    scheduler.start()


def expire_live_calls():
    from dashboard.live import expire_ringing_calls
    try:
        expire_ringing_calls()
    except Exception:
        logger.exception('Expiring live calls failed')


def _claim(appointment: Communication, flag: str) -> bool:
    """Sets |flag| on the appointment, if no one else has: True for the
    process that set it."""
    return Communication.objects.filter(
        pk=appointment.pk, **{flag: False}).update(**{flag: True}) == 1


def _release(appointment: Communication, flag: str):
    Communication.objects.filter(pk=appointment.pk).update(**{flag: False})


def _local_datetime(appointment: Communication, caller: User) -> str:
    """The appointment time in the caller's timezone."""
    try:
        tz = caller.tzinfo
    except Exception:
        tz = dt_timezone.utc
    local = appointment.datetime.astimezone(tz)
    return '{} ({})'.format(local.strftime(DATETIME_FORMAT), local.tzname())


def _in_window(time_left: timedelta, window) -> bool:
    return window[0] < time_left <= window[1]


def send_reminders(now: datetime = None):
    """Sends the appointment reminders that are due."""
    now = now or timezone.now()
    appointments = Communication.objects.filter(
        status=Communication.STATUS_OPEN,
        reminders=True,
        datetime__gt=now,
        datetime__lte=now + ONE_DAY_WINDOW[1],
    ).select_related('caller', 'caller__profile')

    for appointment in appointments:
        caller: User = appointment.caller
        if caller is None:
            continue
        time_left: timedelta = appointment.datetime - now

        if _in_window(time_left, ONE_DAY_WINDOW):
            flag, send = 'one_day_reminder_sent', send_one_day_appointment_reminder
        elif _in_window(time_left, ONE_HOUR_WINDOW):
            flag, send = 'one_hour_reminder_sent', send_one_hour_appointment_reminder
        else:
            continue
        if getattr(appointment, flag) or not _claim(appointment, flag):
            continue

        try:
            # The visitor's language: also for the times worked out here.
            with translation.override(appointment.language or settings.LANGUAGE_CODE):
                send(
                    appointment.link_url,
                    _local_datetime(appointment, caller),
                    time_left_verbose(appointment.datetime),
                    caller.profile.full_name,
                    caller.email,
                    caller.profile.phone,
                    message_url(appointment.uuid),
                    cancel_url(appointment.uuid),
                    appointment=appointment,
                )
        except Exception:
            # Let the next run try again.
            logger.exception('Sending reminder %s of appointment %s failed', flag, appointment.pk)
            _release(appointment, flag)
