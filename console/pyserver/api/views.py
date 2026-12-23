from django.conf import settings
from django.http import (
    HttpRequest,
    JsonResponse,
)
from accounts.models import User
from dashboard.models import (Widget, Communication, CommunicationSession,)
from rest_framework import (viewsets, status)
from rest_framework.response import Response
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.renderers import JSONRenderer
from rest_framework.decorators import action
from rest_framework.views import APIView
from .serializers import (UserSerializer, WidgetSerializer,
                          CommunicationSerializer, CommunicationSessionSerializer,)


import uuid

# Create your views here.


def user_client_board(request):
    """Returns the client board of the logged in user, or None."""
    if request.user and request.user.is_authenticated:
        return request.user.client_board
    return None


class UserViewSet(viewsets.ReadOnlyModelViewSet):
    """
    API endpoint that allows users to be viewed.

    Logged in users see the users of their own client board. The public
    widget may look up a single operator (console user) by id.
    """
    queryset = User.objects.all()
    serializer_class = UserSerializer

    def get_permissions(self):
        if self.action == 'retrieve' and self.kwargs.get('pk') != 'current':
            return [AllowAny()]
        return [IsAuthenticated()]

    def get_queryset(self):
        board = user_client_board(self.request)
        if board is not None:
            return User.objects.filter(client_board=board)
        # Anonymous widget visitors: active operators only.
        return User.objects.filter(is_active=True, is_admin=True)

    def get_object(self):
        pk = self.kwargs.get('pk')

        if pk == "current":
            return self.request.user

        return super(UserViewSet, self).get_object()


class ApplicationSettingsView(APIView):
    """
    API endpoint that allows application settings to be viewed.
    Public: the embedded widget needs the service URLs.
    """
    permission_classes = [AllowAny]

    def get(
        self,
        request: HttpRequest
    ):
        return Response({
            'video_app_url': settings.VIDEOCHAT_APP_URL,
            'console_app_url': settings.CONSOLE_APP_URL,
            'ws_service_url': settings.WEB_SERVICE_URL,
            'admin_email_address': settings.ADMIN_EMAIL,
        })


class WidgetViewSet(viewsets.ReadOnlyModelViewSet):
    """
    API endpoint that allows widgets to be viewed.

    Logged in users list the widgets of their own client board. The public
    widget may look up a single active widget by id.
    """
    queryset = Widget.objects.all()
    serializer_class = WidgetSerializer

    def get_permissions(self):
        if self.action == 'retrieve':
            return [AllowAny()]
        return [IsAuthenticated()]

    def get_queryset(self):
        board = user_client_board(self.request)
        if board is not None:
            return Widget.objects.filter(client_board=board)
        return Widget.objects.filter(active=True)


class CommunicationSessionViewSet(viewsets.ReadOnlyModelViewSet):
    """
    API endpoint that allows communication sessions of the logged in
    user's client board to be viewed and their status changed.
    """
    queryset = CommunicationSession.objects.all()
    serializer_class = CommunicationSessionSerializer

    def get_permissions(self):
        # The widget visitor rates the session after the call.
        if self.action == 'set_rate':
            return [AllowAny()]
        return [IsAuthenticated()]

    def get_queryset(self):
        board = user_client_board(self.request)
        if board is not None:
            return CommunicationSession.objects.filter(
                communication__client_board=board)
        if self.action == 'set_rate':
            return CommunicationSession.objects.all()
        return CommunicationSession.objects.none()

    @action(detail=True, renderer_classes=[JSONRenderer])
    def room_uuid(self, request, *args, **kwargs):
        return Response({'uuid': uuid.uuid5(uuid.NAMESPACE_DNS, kwargs['str'])})

    @action(detail=True, renderer_classes=[JSONRenderer])
    def set_status(self, request: HttpRequest, *args, **kwargs) -> JsonResponse:
        communication_session: CommunicationSession = self.get_object()
        status: int = int(kwargs['status'])
        communication_session.status = status

        # If status change is caused by an user interaction
        if (status > CommunicationSession.STATUS_CANCELLED):
            communication_session.attendant = self.request.user
        communication_session.save()

        # Complete communication if session is accepted
        if (status in [6]):
            communication: Communication = communication_session.communication
            if communication is not None:
                communication.status = Communication.STATUS_COMPLETED
                communication.save()

        # Close communication if session is rejected or cancelled
        if (status in [CommunicationSession.STATUS_CANCELLED, CommunicationSession.STATUS_REJECTED]):
            communication: Communication = communication_session.communication
            if communication is not None:
                communication.status = Communication.STATUS_CLOSED
                communication.save()
        return JsonResponse({'result': 'ok'})

    @action(detail=True, renderer_classes=[JSONRenderer])
    def set_rate(self, request, *args, **kwargs):
        communication_session = self.get_object()
        rate = int(kwargs['rate'])
        if rate < 1 or rate > 5:
            raise ValidationError({'rate': 'Rate must be between 1 and 5.'})
        communication_session.rate = rate
        communication_session.save()
        return Response({'result': 'ok'})

    @action(detail=True, renderer_classes=[JSONRenderer])
    def pending_sessions(self, request, *args, **kwargs):
        sessions = self.get_queryset().filter(
            status=CommunicationSession.STATUS_CREATED)
        objs = []
        for session in sessions:
            caller_name = None
            if session.communication is not None:
                caller_name = session.communication.caller_name
            objs.append({
                'id': session.id,
                'uuid': session.uuid,
                'client': caller_name
            })
        return Response(objs)


class CommunicationViewSet(viewsets.ModelViewSet):
    """
    API endpoint that allows call records of the logged in user's client
    board to be viewed and created.
    """
    queryset = Communication.objects.all()
    serializer_class = CommunicationSerializer
    permission_classes = [IsAuthenticated]
    http_method_names = ['get', 'post', 'head', 'options']

    def get_queryset(self):
        return Communication.objects.filter(
            client_board=self.request.user.client_board)

    def perform_create(self, serializer):
        widget_uuid = serializer.validated_data.get('widget_uuid')
        if not Widget.objects.filter(
                uuid=widget_uuid, client_board=self.request.user.client_board).exists():
            raise ValidationError({'widget_uuid': 'Unknown widget.'})
        serializer.save()

    @action(detail=True, renderer_classes=[JSONRenderer])
    def create_with_session(self, request, *args, **kwargs):
        pass
