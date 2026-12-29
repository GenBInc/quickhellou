from django.urls import path, re_path
from django.views.static import serve
from django.views.i18n import JavaScriptCatalog
from django.conf.urls import include
from django.conf.urls.static import static
from django.contrib import admin
from django.contrib.staticfiles.urls import staticfiles_urlpatterns
from django.conf import settings

from console.csp_report import csp_report
from console.seo import robots_txt
from common.language import set_language

admin.autodiscover()

urlpatterns = [
    path('jsi18n/', JavaScriptCatalog.as_view(), name='javascript-catalog'),
    path('csp-report/', csp_report, name='csp-report'),
    path('robots.txt', robots_txt, name='robots'),
    path('language/', set_language, name='set_language'),
    path('admin/', admin.site.urls),
	path('dashboard/', include(('dashboard.urls', 'dashboard'), namespace='dashboard')),
    path('', include(('accounts.urls', 'accounts'), namespace='accounts')), 
    path('api/', include('api.urls'))
]

urlpatterns += staticfiles_urlpatterns()
urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)

# staticfiles_urlpatterns() and static() only work with DEBUG on; keep serving
# static and uploaded media files the same way when DEBUG is off.
if not settings.DEBUG:
    urlpatterns += [
        re_path(r'^static/(?P<path>.*)$', serve, {'document_root': settings.STATIC_ROOT}),
        re_path(r'^media/(?P<path>.*)$', serve, {'document_root': settings.MEDIA_ROOT}),
    ]
