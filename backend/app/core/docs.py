"""Development Swagger UI using the API's cookie and CSRF protection."""

import json

from starlette.responses import HTMLResponse


def swagger_html(root_path: str, csrf_cookie_name: str) -> HTMLResponse:
    configuration = json.dumps(
        {
            "openapiUrl": f"{root_path}/openapi.json",
            "csrfUrl": f"{root_path}/api/v1/auth/csrf",
            "csrfCookieName": csrf_cookie_name,
        }
    )
    # Configuration is embedded in a script, so HTML delimiters must be escaped.
    configuration = (
        configuration.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    )
    return HTMLResponse(
        """<!DOCTYPE html>
<html>
<head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Midori API - Swagger UI</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css">
</head>
<body>
    <div id="swagger-ui"></div>
    <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
    const configuration = """
        + configuration
        + """;

    async function prepareCsrf(request) {
        const method = (request.method || 'GET').toUpperCase();
        if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return request;

        const url = new URL(request.url, window.location.href);
        if (url.origin !== window.location.origin) {
            throw new Error('Swagger supports mutations only on the same origin.');
        }

        // Bootstrap before each mutation: login/logout can rotate the cookies.
        const response = await fetch(configuration.csrfUrl, {
            credentials: 'same-origin',
            cache: 'no-store',
        });
        if (!response.ok) {
            throw new Error('Could not prepare CSRF cookies: HTTP ' + response.status);
        }
        const prefix = configuration.csrfCookieName + '=';
        const cookie = document.cookie.split(';').map(value => value.trim())
            .find(value => value.startsWith(prefix));
        if (!cookie) throw new Error('The browser did not save the CSRF cookie.');

        request.headers = request.headers || {};
        request.headers['X-CSRF-Token'] = decodeURIComponent(cookie.slice(prefix.length));
        request.credentials = 'include';
        return request;
    }

    const ui = SwaggerUIBundle({
        url: configuration.openapiUrl,
        dom_id: '#swagger-ui',
        deepLinking: true,
        withCredentials: true,
        requestInterceptor: prepareCsrf,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIBundle.SwaggerUIStandalonePreset],
    });
    </script>
</body>
</html>"""
    )
