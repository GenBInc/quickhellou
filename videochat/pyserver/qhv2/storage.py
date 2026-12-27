"""Static files with a content hash in their names.

`python manage.py collectstatic` (run when the container starts) copies
pyserver/static to pyserver/staticfiles, adds a hashed, compressed copy of
every file (css/quickhellou.3f2a9c1b7e04.css) and writes the manifest that
`{% static %}` reads. Hashed files are cached by browsers for a year, so a
deploy is seen at once and repeat visits download nothing.

The unhashed originals stay next to them: webpack loads its chunks and the
background-blur model by fixed paths (/static/js/chunks/..., /static/mediapipe/...).
"""
from django.core.exceptions import SuspiciousFileOperation
from whitenoise.storage import CompressedManifestStaticFilesStorage


class StaticStorage(CompressedManifestStaticFilesStorage):
    # A file missing from the manifest (no collectstatic yet, e.g. in tests,
    # or a template naming a file that does not exist) gets its plain URL
    # instead of a server error.
    manifest_strict = False

    def stored_name(self, name):
        try:
            return super().stored_name(name.lstrip('/'))
        except (ValueError, SuspiciousFileOperation):
            return name
