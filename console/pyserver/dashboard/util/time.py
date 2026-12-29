from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from re import (
    search,
    compile,
    Match,
    Pattern,
)
from datetime import (
    datetime,
    timedelta,
)
from dashboard.models import (
    UserWorkingHours,
    Communication,
)
from accounts.models import (
    User,
)
from django.utils.timezone import make_aware
from django.utils import timezone
from django.utils.translation import ngettext

TIMEZONE_UTC = ZoneInfo('UTC')

# Appointments in these states hold their time slot.
BLOCKING_STATUSES = (Communication.STATUS_PENDING, Communication.STATUS_OPEN)

TIME_FORMAT: str = '%I:%M %p'
DAY_TIME_FORMAT: str = '%d %I:%M %p'
DATETIME_FORMAT: str = '%Y-%m-%d %I:%M %p'
DEFAULT_FROM_HOUR: str = '09'
DEFAULT_TO_HOUR: str = '05'
DEFAULT_MINUTES: str = '00'
DEFAULT_FROM_ABBREVIATION: str = 'AM'
DEFAULT_TO_ABBREVIATION: str = 'PM'

DAYS: list[str] = ['1', '2', '3', '4', '5', '6', '0']
HOURS: list[str] = ['01', '02', '03', '04', '05',
                    '06', '07', '08', '09', '10', '11', '12', ]
MINUTES: list[str] = ['00', '15', '30', '45', ]

RANGE_PATTERN: Pattern = compile(
    '^(\d)\s((\d{2})\:(\d{2})\s(AM|PM))\s((\d{2})\:(\d{2})\s(AM|PM))$')
TIME_PATTERN: Pattern = compile(
    '^(\d{2}):(\d{2})\s(AM|PM)$')
DAY_PATTERN: Pattern = compile(
    '^()(\d{2}):(\d{2})\s(AM|PM)$')
TIME_INTERVAL_VARIABLES: dict[str, list[float]] = {
    '15': [4, .25],
    '30': [2, .5],
    '45': [1.5, .75],
    '60': [1, 1],
}


def get_day(date_time: str) -> str:
    range_result: Match[str] = search(RANGE_PATTERN, date_time)
    return range_result.group(1)


def get_datetime_from(date_time: str) -> str:
    range_result: Match[str] = search(RANGE_PATTERN, date_time)
    return range_result.group(2)


def get_datetime_to(date_time: str) -> str:
    range_result: Match[str] = search(RANGE_PATTERN, date_time)
    return range_result.group(6)


def get_hour(time: str) -> str:
    time_result: Match[str] = search(TIME_PATTERN, time)
    return time_result.group(1)


def get_minutes(time: str) -> str:
    time_result: Match[str] = search(TIME_PATTERN, time)
    return time_result.group(2)


def get_time_abbreviation(time: str) -> str:
    time_result: Match[str] = search(TIME_PATTERN, time)
    return time_result.group(3)


def get_from_hour(date_time: str) -> str:
    if 'None' in date_time:
        return DEFAULT_FROM_HOUR
    datetime: str = get_datetime_from(date_time)
    return get_hour(datetime)


def get_from_minutes(date_time: str) -> str:
    if 'None' in date_time:
        return DEFAULT_MINUTES
    datetime: str = get_datetime_from(date_time)
    return get_minutes(datetime)


def get_from_time_abbreviation(date_time: str) -> str:
    if 'None' in date_time:
        return DEFAULT_FROM_ABBREVIATION
    datetime: str = get_datetime_from(date_time)
    return get_time_abbreviation(datetime)


def get_to_hour(date_time: str) -> str:
    if 'None' in date_time:
        return DEFAULT_TO_HOUR
    datetime: str = get_datetime_to(date_time)
    return get_hour(datetime)


def get_to_minutes(date_time: str) -> str:
    if 'None' in date_time:
        return DEFAULT_MINUTES
    datetime: str = get_datetime_to(date_time)
    return get_minutes(datetime)


def get_to_time_abbreviation(date_time: str) -> str:
    if 'None' in date_time:
        return DEFAULT_TO_ABBREVIATION
    datetime: str = get_datetime_to(date_time)
    return get_time_abbreviation(datetime)


def get_day_group(
    self,
    day_code: int
):
    time_field_key_regex: Pattern = compile('^day\d\_\d$')
    return filter(lambda x: 'day{}'.format(day_code) in x and time_field_key_regex.match(x), self.fields.keys())


def get_minutes(interval: int) -> list[str]:
    """Gets minutes list according to declared interval.

    Args:
        interval (int): the interval in minutes

    Returns:
        list[str]: the list of available minutes
    """
    pass


def collect_weekly_hours(
    user: User
):
    """Collects and serializie weekly working hours.

    Args:
        user (User): the user

    Returns:
        _type_: the serialized working hours
    """
    # Get user related saved working hours
    working_hours_entries: list[UserWorkingHours] = UserWorkingHours.objects.filter(
        user=user).all()

    # Collect time range values per day
    time_ranges: dict[str, list[str]] = collect_time_ranges(
        working_hours_entries)

    day_fields: dict[str, list[str]] = {}
    for day_code in time_ranges:
        datetime_ranges: list[str] = time_ranges[day_code]
        for index, datetime_range in enumerate(datetime_ranges):
            field_name: str = 'day{}_{}'.format(day_code, index+1)
            if not day_fields.get(field_name):
                day_fields[field_name] = []
            day_fields[field_name].append(datetime_range)

    weekly_hours: dict[str, list[str]] = {}
    for day_code in time_ranges:
        datetime_ranges: list[str] = time_ranges[day_code]
        daily_hours: list[datetime] = []
        for index, datetime_range in enumerate(datetime_ranges):
            search_result: Match[str] = search(RANGE_PATTERN, datetime_range)
            datetime_from_str: str = search_result.group(2)
            datetime_to_str: str = search_result.group(6)
            datetime_from: datetime = datetime.strptime(
                datetime_from_str, TIME_FORMAT)
            datetime_to: datetime = datetime.strptime(
                datetime_to_str, TIME_FORMAT)
            delta = datetime_to - datetime_from
            hours = int(delta.seconds / 60 / 60 *
                        TIME_INTERVAL_VARIABLES[user.time_interval][0])
            for i in range(hours):
                working_hour: datetime = datetime_from + \
                    timedelta(
                        hours=i * TIME_INTERVAL_VARIABLES[user.time_interval][1])
                daily_hours.append(working_hour)
        daily_hours = sorted(
            list(set(daily_hours)), key=lambda x: x)
        weekly_hours[day_code] = daily_hours

    return weekly_hours


def filter_upcoming_hours(
    user: User,
    day_date: datetime,
    all_working_hours: list
) -> list:
    """Filter upcoming hours.

    Args:
        user (User): the user
        day_date (datetime): the current date
        all_working_hours (list): all working hours 

    Returns:
        list: the hours list
    """
    if not all_working_hours:
        return []

    now: datetime = datetime.now(user.tzinfo)

    if not day_date.date().__eq__(now.date()):
        return list(map(lambda working_hour: datetime(
            day_date.year,
            day_date.month,
            day_date.day,
            working_hour.hour,
            working_hour.minute,
            0,
            0,
            user.tzinfo
        ), all_working_hours))

    upcoming_dates: list = []
    for working_time in all_working_hours:
        working_time_aware: datetime = make_aware(
            working_time, user.tzinfo)
        today_working_time: datetime = now.replace(hour=working_time_aware.hour,
                                                   minute=working_time_aware.minute,
                                                   second=0, microsecond=0)
        if now < today_working_time:
            upcoming_dates.append(today_working_time)
    return upcoming_dates


def filter_available_hours(
    user: User,
    day: datetime,
    appointments: list[Communication],
    upcoming_working_hours: list
) -> list:
    """Filters out the working hours already taken by an appointment.

    Args:
        user (User): the user
        day (datetime): the current day
        appointments (list[Communication]): the appointments list
        upcoming_working_hours (list): working hours, aware datetimes

    Returns:
        list: the hours list
    """
    # Compare instants: appointments are stored in UTC, working hours are in
    # the operator's timezone. (This used to compare a datetime with a date,
    # which never matched, so booked hours were offered again.)
    busy: set = {
        appointment.datetime.astimezone(TIMEZONE_UTC)
        for appointment in appointments
        if appointment.status in BLOCKING_STATUSES and appointment.datetime
    }
    return [
        working_time for working_time in upcoming_working_hours
        if working_time.astimezone(TIMEZONE_UTC) not in busy
    ]


def is_working_hour(user: User, slot: datetime) -> bool:
    """True when |slot| starts one of the user's bookable working hours."""
    local: datetime = slot.astimezone(user.tzinfo)
    day_hours: list = collect_weekly_hours(user).get(local.strftime('%w')) or []
    return any(
        hour.hour == local.hour and hour.minute == local.minute
        for hour in day_hours
    )


def parse_timezone(timezone_key: str):
    """The ZoneInfo for |timezone_key|, or None if it isn't a valid zone."""
    if not timezone_key or len(timezone_key) > 64:
        return None
    try:
        return ZoneInfo(timezone_key)
    except (ZoneInfoNotFoundError, ValueError):
        return None


def set_timezone(timezone_key: str):
    """Activates timezone by key.

    Args:
        timezone_key (str): the timezone key
    """
    zone_info = parse_timezone(timezone_key)
    if zone_info:
        timezone.activate(zone_info)


def time_left_delta(datetime_to: datetime) -> timedelta:
    """Returns time left to given datetime as time diff.

    Args:
        datetime_to (datetime): end date time

    Returns:
        str: the time delta
    """
    return datetime_to - timezone.now()


def one_day_left_delta(datetime_to: datetime) -> bool:
    """Checks if about one day (23 to 24 hours) is left to date."""
    delta: timedelta = time_left_delta(datetime_to)
    return timedelta(hours=23) < delta <= timedelta(hours=24)


def one_hour_left_delta(datetime_to: datetime) -> bool:
    """Checks if at most one hour is left to date."""
    delta: timedelta = time_left_delta(datetime_to)
    return timedelta(0) < delta <= timedelta(hours=1)


def time_left_verbose(datetime_to: datetime) -> str:
    """Returns time left to given datetime.

    Args:
        datetime_to (datetime): end date time 

    Returns:
        str: e.g. '2 hours, 5 minutes', in the active language
    """
    left: timedelta = time_left_delta(datetime_to)
    minutes: int = max(int(left.total_seconds() // 60), 0)
    days, minutes = divmod(minutes, 24 * 60)
    hours, minutes = divmod(minutes, 60)
    parts: list[str] = []
    if days:
        parts.append(ngettext('%(count)d day', '%(count)d days', days) % {'count': days})
    if hours:
        parts.append(ngettext('%(count)d hour', '%(count)d hours', hours) % {'count': hours})
    if minutes or not parts:
        parts.append(ngettext('%(count)d minute', '%(count)d minutes', minutes) % {'count': minutes})
    return ', '.join(parts)


def collect_time_ranges(
    working_hour_entries: list[UserWorkingHours]
) -> dict[str, list[str]]:
    """Collects time range values per day

    Args:
        working_hour_entries (list[UserWorkingHours]): the working hours entries

    Returns:
        dict[str, list[str]]: the time ranges
    """
    time_ranges: dict[str, list[str]] = {}
    for working_hours in working_hour_entries:
        time_result: Match[str] = search(RANGE_PATTERN, working_hours.time)
        day: str = time_result.group(1)

        if not time_ranges.get(day):
            time_ranges[day] = []
        time_ranges[day].append(working_hours.time)
    return time_ranges


def format_day_with_ordinal(date: datetime) -> str:
    """Formats date with ordinal suffix.

    Args:
        date (datetime): the date

    Returns:
        str: the formatted day
    """
    return '{}{}'.format(date.day, {'1': 'st', '2': 'nd', '3': 'rd'}.get(str(date.day)[-1:], 'th'))
