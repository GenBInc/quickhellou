# Test settings for tests/run-unit.sh (video chat): SQLite in memory, placeholder
# values for the settings production takes from the environment.
import os
for k, v in {
    'SECRET_KEY': 'test-only-key', 'EMAIL_HOST': 'localhost', 'EMAIL_PORT': '25',
    'EMAIL_HOST_USER': '', 'EMAIL_HOST_PASSWORD': '', 'EMAIL_USE_SSL': 'False',
    'VIDEOCHAT_APP_HOST': 'localhost:8080', 'TURN_SERVER_BASE_URL': 'turn.example:3478',
    'TURN_SERVER_USERNAME': 'hellou', 'COLLIDER_SERVER_BASE_URL': 'collider.example:8099',
    'REDIS_HOST': 'localhost', 'REDIS_PORT': '6379', 'ADMIN_EMAIL': 'a@example.com',
}.items():
    os.environ.setdefault(k, v)
from qhv2.settings import *  # noqa
DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': ':memory:'}}
SECURE_SSL_REDIRECT = False
