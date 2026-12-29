from django.urls import path, include

from rest_framework import routers, serializers, viewsets
from rest_framework.decorators import api_view

from .views import host, main, scheduler
from . import views


urlpatterns = [
    path('', views.MainPage.as_view(), name='main'),
    path('problem', views.ProblemPage.as_view(), name='problem'),
    path('contact', views.ContactPage.as_view(), name='contact'),
    path('terms-of-use', views.TermsOfUsePage.as_view(), name='terms-of-use'),
    path('policy', views.PolicyPage.as_view(), name='policy'),
    path('scheduler', scheduler.SchedulerStart.as_view(), name='scheduler'),
    path('full', views.FullRoomPage.as_view(), name='full'),
    path('widget_test', views.WidgetTest.as_view(), name='widget_test'),
    path('join/<slug:room_id>', views.JoinPage.as_view(), name='join'),
    path('knock/<slug:room_id>/<slug:knock_id>', host.KnockPage.as_view(), name='knock'),
    path('host/<slug:room_id>', host.HostPage.as_view(), name='host'),
    path('leave/<slug:room_id>/<slug:client_id>', views.LeavePage.as_view(), name='leave'),
    path('bye/<slug:room_id>/<slug:client_id>', views.ByePage.as_view(), name='leave'),
    path('sessions-getter/<slug:room_id>', views.SessionsGetterPage.as_view(), name='sessions-getter'),
    path('consume/<slug:room_id>/<slug:session_id>/<slug:client_id>', views.ConsumePage.as_view(), name='consume'),
    path('removeRoom/<slug:room_id>', views.RemoveRoomPage.as_view(), name='removeRoom'),
    path('message/<slug:room_id>/<slug:client_id>', views.MessagePage.as_view(), name='message'),
    path('sessionmessage/<slug:room_id>/<slug:session_id>/<slug:client_id>', views.SessionMessagePage.as_view(), name='sessionmessage'),
    path('params', views.ParamsPage.as_view(), name='params'),
    path('sendinvitation', views.SendInvitation.as_view(), name='sendinvitation'),
    path('scheduler/<slug:room_id>', scheduler.SchedulerPage.as_view(), name='scheduler-room'),
    path('r/<slug:room_id>', views.RoomPage.as_view(), name='r'),
    path('r/<slug:room_id>/<slug:additional_param>', views.RoomPageWithAdditionalParam.as_view(), name='r'),
]