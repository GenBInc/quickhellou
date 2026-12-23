from django.http import HttpRequest, HttpResponse

# ---------------------------------------------------------------------------
# Client IP behind the Apache reverse proxy
# ---------------------------------------------------------------------------
# Apache proxies to the app container, so REMOTE_ADDR is the proxy (seen from
# the container as the Docker network gateway) and the visitor's address is
# the last hop Apache appended to X-Forwarded-For. That header is trusted only
# when the connection itself comes from one of these networks; a visitor
# connecting from the internet can't spoof it. Override with a comma
# separated TRUSTED_PROXY_NETWORKS.
import ipaddress
import os

_DEFAULT_TRUSTED_PROXY_NETWORKS = (
    '127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,'
    # Docker networks of videochat and console (see the docker-compose files)
    '192.170.0.0/24,192.180.0.0/24'
)
TRUSTED_PROXY_NETWORKS = [
    ipaddress.ip_network(n.strip(), strict=False)
    for n in os.environ.get('TRUSTED_PROXY_NETWORKS', _DEFAULT_TRUSTED_PROXY_NETWORKS).split(',')
    if n.strip()
]


def _is_trusted_proxy(address):
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(ip in network for network in TRUSTED_PROXY_NETWORKS)


def client_ip(request):
    """The visitor's IP address, also when the request came through Apache."""
    remote_addr = request.META.get('REMOTE_ADDR', '') or 'unknown'
    if not _is_trusted_proxy(remote_addr):
        return remote_addr
    hops = [h.strip() for h in request.META.get('HTTP_X_FORWARDED_FOR', '').split(',') if h.strip()]
    # Walk from the right: the first hop that isn't one of our proxies is the
    # visitor. Anything further left was sent by the visitor and can be forged.
    for hop in reversed(hops):
        try:
            ipaddress.ip_address(hop)
        except ValueError:
            break
        if not _is_trusted_proxy(hop):
            return hop
    return remote_addr


def ratelimited_response(
    request: HttpRequest,
    exception: Exception = None
) -> HttpResponse:
    """Returns a 429 Too Many Requests response when rate limit is exceeded.

    Args:
        request (HttpRequest): the HTTP request
        exception (Exception): the rate limit exception

    Returns:
        HttpResponse: 429 response
    """
    return HttpResponse(
        'Too many requests. Please try again later.',
        status=429,
        content_type='text/plain'
    )
