# -*- coding: utf-8 -*-
from __future__ import unicode_literals
from django.http import (
    HttpRequest,
    HttpResponse,
    HttpResponseRedirect
)
from django.conf import settings
from django.shortcuts import render
from django.contrib import messages
from django.contrib.auth import login, logout
from django.contrib.auth.decorators import login_required
from django.contrib.auth.tokens import default_token_generator
from django.core.mail import send_mail
from django.db import transaction
from django.shortcuts import get_object_or_404, redirect, render
from django.utils.http import url_has_allowed_host_and_scheme
from django.views.decorators.http import require_POST
from django.template.loader import render_to_string
from django.utils import translation
from django.utils.encoding import force_bytes
from django.utils.translation import gettext as _, gettext_noop
from django.utils.http import urlsafe_base64_decode, urlsafe_base64_encode
from django_ratelimit.decorators import ratelimit

from accounts.backends import is_console_operator
from common import recaptcha
from dashboard.ratelimit import client_ip
from accounts.models import User, Profile
from accounts.forms import (
    ForgotPasswordForm,
    ProfileForm,
    ProfileMetaForm,
    ResetPasswordForm,
    UserForm,
    WidgetForm,
    ProfileThumbnailForm,
    UserAuthorizationForm,
)
from dashboard.models import (
    ClientBoard,
)


def home_view(
    request: HttpRequest
) -> HttpResponseRedirect:
    return redirect('/login')


@transaction.atomic
@ratelimit(key='ip', rate='5/h', method='POST', block=True)
def signup_view(
    request: HttpRequest
) -> HttpResponse:
    """Signup view.

    Args:
        request (HttpRequest): the HTTP request

    Returns:
        HttpResponse: the HTTP response
    """
    if request.method == 'POST':
        user_form: UserForm = UserForm(request.POST)
        profile_form: ProfileForm = ProfileForm(request.POST)
        widget_form: WidgetForm = WidgetForm(request.POST)
        profile_meta_form: ProfileMetaForm = ProfileMetaForm(request.POST)
        if not human(request, 'signup'):
            pass
        elif user_form.is_valid() and profile_meta_form.is_valid() and profile_form.is_valid():
            # Create client board
            client_board: ClientBoard = ClientBoard.objects.create()
            # Create new user and grant owner permissions
            user: User = user_form.save(client_board)
            user.set_password(user_form.cleaned_data['password'])
            user.is_admin = True
            user.set_as_default_admin()
            user.save()
            # Save profile form
            profile_form.save(
                profile_form.cleaned_data['full_name'].strip(), user)

            # email notification
            subject: str = gettext_noop('QuickHellou - New User')
            recipients: list[str] = [settings.ADMIN_EMAIL]
            email_params: dict = {'username': user.first_name, 'email': user.email, 'full_name': user.get_full_name,
                                  'phone': user.profile.phone, 'console_app_url': settings.CONSOLE_APP_URL}
            send_email_notification(subject, recipients, email_params,
                                    'accounts/email/signup-admin.txt', 'accounts/email/signup-admin.html',
                                    language=settings.LANGUAGE_CODE)
            # send email to client user
            recipients: list[str] = [user.email]
            send_email_notification(gettext_noop('Welcome to QuickHellou!'), recipients, email_params,
                                    'accounts/email/signup-client.txt', 'accounts/email/signup-client.html')

            # handle success action
            messages.success(
                request, _('Your profile is created. You can log in now.'))
            return redirect('accounts:login')
        else:
            messages.error(request, _('Please correct the errors below.'))
    else:
        user_form = UserForm()
        profile_form = ProfileForm()
        widget_form = WidgetForm()
        profile_meta_form = ProfileMetaForm()

    return render(request, 'accounts/signup.html', {
        'user_form': user_form,
        'profile_form': profile_form,
        'widget_form': widget_form,
        'profile_meta_form': profile_meta_form})


def human(request: HttpRequest, action: str) -> bool:
    """reCAPTCHA (common/recaptcha.py): False, with a message, for a bot."""
    if recaptcha.verify(request, action, client_ip(request)):
        return True
    messages.error(request, _('We could not confirm that you are not a robot. Please try again.'))
    return False


@ratelimit(key='ip', rate='10/5m', method='POST', block=True)
def login_view(
    request: HttpRequest
) -> HttpResponse:
    """Login view.

    Args:
        request (HttpRequest): the HTTP request

    Returns:
        HttpResponse: the HTTP response
    """
    if request.method == 'POST':
        form: UserAuthorizationForm = UserAuthorizationForm(data=request.POST)
        if human(request, 'login') and form.is_valid():
            is_authenticated: bool = form.login(request)
            next_url: str = request.POST.get('next', '')
            # Only follow `next` within this site (no open redirect).
            if is_authenticated and next_url and url_has_allowed_host_and_scheme(
                    next_url, allowed_hosts={request.get_host()},
                    require_https=request.is_secure()):
                return redirect(next_url)
            elif is_authenticated:
                return redirect('dashboard:home')
            
    else:
        form: UserAuthorizationForm = UserAuthorizationForm()
    return render(request, 'accounts/login.html', {'form': form})


def logout_view(request) -> HttpResponseRedirect:
    if request.method == 'POST':
        logout(request)
        return redirect('accounts:login')


def terms_of_use_view(request) -> HttpResponse:
    """Terms of use view.

    Args:
        request (HttpRequest): the HTTP request

    Returns:
        HttpResponse: the HTTP response
    """
    return render(request, 'accounts/terms-of-use.html')


def privacy_policy_view(request) -> HttpResponse:
    """Privacy policy view.

    Args:
        request (HttpRequest): the HTTP request

    Returns:
        HttpResponse: the HTTP response
    """
    return render(request, 'accounts/privacy-policy.html')


@ratelimit(key='ip', rate='5/h', method='POST', block=True)
def forgot_password_view(
    request: HttpRequest
) -> HttpResponse:
    """Forget password view.

    Args:
        request (HttpRequest): the HTTP request

    Returns:
        HttpResponse: the HTTP response
    """
    if request.method == 'POST':
        form: ForgotPasswordForm = ForgotPasswordForm(data=request.POST)
        if human(request, 'forgot_password') and form.is_valid():
            receiver_email: str = form.cleaned_data['email']
            user: User = User.objects.filter(
                email__iexact=receiver_email, is_active=True).first()
            # Only console operators can log in, so only they get reset links.
            if user is not None and not is_console_operator(user):
                user = None
            if user is not None:
                subject = gettext_noop('QuickHellou - Reset Your Password')
                recipients = [receiver_email]
                email_params = {
                    'username': user.first_name, 'console_app_url': settings.CONSOLE_APP_URL} | user_token_params(user)
                send_email_notification(subject, recipients, email_params,
                                        'accounts/email/forgot-password.txt', 'accounts/email/forgot-password.html')
                messages.success(
                    request, _("We've sent you instructions how to reset your password. Please check your email account."))
            else:
                messages.error(
                    request, _("Account with given email address doesn't exist."))
    else:
        form = ForgotPasswordForm()
    return render(request, 'accounts/forgot-password.html', {'form': form})


def user_token_params(user: User) -> dict:
    """Builds the uidb64/token pair used in password reset and activation links.

    The token is signed with SECRET_KEY and bound to the user's current
    password hash and last login, so it stops working once the password
    is set and expires after settings.PASSWORD_RESET_TIMEOUT.
    """
    return {
        'uidb64': urlsafe_base64_encode(force_bytes(user.pk)),
        'token': default_token_generator.make_token(user),
    }


def get_user_from_token(uidb64: str, token: str):
    """Returns the user the link was issued for, or None if it is invalid."""
    try:
        user_id = urlsafe_base64_decode(uidb64).decode()
        user = User.objects.get(pk=user_id)
    except (TypeError, ValueError, OverflowError, User.DoesNotExist):
        return None
    if not default_token_generator.check_token(user, token):
        return None
    return user


def reset_password_view(
    request: HttpRequest,
    uidb64: str,
    token: str
) -> HttpResponse:
    """Reset password view.

    Args:
        request (HttpRequest): the HTTP request
        uidb64 (str): the base64 encoded user id
        token (str): the password reset token

    Returns:
        HttpResponse: the HTTP response
    """
    user = get_user_from_token(uidb64, token)
    if user is None:
        messages.error(
            request, _('This password reset link is invalid or has expired. Please request a new one.'))
        return redirect('accounts:forgot-password')
    if request.method == 'POST':
        form: ResetPasswordForm = ResetPasswordForm(data=request.POST)
        if form.is_valid():
            user.set_password(form.cleaned_data['new_password'])
            user.save()
            messages.success(
                request, _('Your password is now set. You may log in with your new password.'))
            return redirect('accounts:login')
        else:
            messages.error(request, _('Please correct the errors below.'))
    else:
        form = ResetPasswordForm()
    return render(request, 'accounts/reset-password.html', context={
        'uidb64': uidb64, 'token': token, 'form': form})


def get_own_profile(request: HttpRequest, profile_id: int) -> Profile:
    """Returns the logged in user's profile; any other id is a 404."""
    return get_object_or_404(Profile, id=profile_id, user=request.user)


@require_POST
@login_required
def upload_thumbnail(
    request: HttpRequest,
    profile_id: int
) -> HttpResponseRedirect:
    profile = get_own_profile(request, profile_id)
    form = ProfileThumbnailForm(request.POST, request.FILES, instance=profile)
    if form.is_valid():
        form.save()
    else:
        for error in form.errors.get('thumbnail', []):
            messages.error(request, error)
    return redirect('dashboard:home')


@require_POST
@login_required
def delete_thumbnail(
    request: HttpRequest,
    profile_id: int
) -> HttpResponseRedirect:
    profile = get_own_profile(request, profile_id)
    profile.thumbnail = "images/user.svg"
    profile.save()
    return redirect('dashboard:home')


def activate_user_view(
    request: HttpRequest,
    uidb64: str,
    token: str
) -> HttpResponse:
    user = get_user_from_token(uidb64, token)
    if user is None or user.is_password_set:
        messages.error(
            request, _('This activation link is invalid, expired or already used.'))
        return redirect('accounts:login')
    if request.method == 'POST':
        form = ResetPasswordForm(data=request.POST)
        if form.is_valid():
            user.set_password(form.cleaned_data['new_password'])
            user.is_password_set = True
            user.save()
            messages.success(
                request, _('Your account has been activated. You may log in now.'))
            return redirect('accounts:login')
    else:
        form = ResetPasswordForm()
    return render(request, 'accounts/activate-user.html', context={
        'user': user,
        'uidb64': uidb64,
        'token': token,
        'form': form,
    })


def send_email_notification(
    subject: str,
    recipients: list[str],
    email_params: dict,
    text_template_url: str,
    html_template_url: str,
    language: str | None = None
) -> int:
    """Sends an account email. |subject| is an untranslated msgid
    (gettext_noop); subject and body are in |language|, by default the
    active one (the visitor's)."""
    with translation.override(language or translation.get_language()):
        subject = _(subject)
        message_plain: str = render_to_string(text_template_url, email_params)
        message_html: str = render_to_string(html_template_url, email_params)
    return send_mail(
        subject,
        message_plain,
        settings.ADMIN_EMAIL,
        recipients,
        html_message=message_html
    )
