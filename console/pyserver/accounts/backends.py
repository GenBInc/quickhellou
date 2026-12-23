from django.contrib.auth.backends import ModelBackend


def is_console_operator(user) -> bool:
    """True for users who may use the console (not widget visitors).

    Operators are created with is_admin=True and dashboard permissions by
    the signup and team views; superusers keep access to the Django admin.
    Widget visitors get neither.
    """
    return bool(
        getattr(user, 'is_admin', False)
        or getattr(user, 'is_superuser', False)
        or user.user_permissions.filter(codename__startswith='is_default_').exists()
    )


class ConsoleUserBackend(ModelBackend):
    """Authenticates console operators only.

    Widget visitors are stored as User rows too (as appointment callers), but
    they must never get a console session, even if they set a password via
    the password reset flow.
    """

    def user_can_authenticate(self, user):
        return super().user_can_authenticate(user) and is_console_operator(user)
