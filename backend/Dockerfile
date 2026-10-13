# syntax=docker/dockerfile:1
FROM python:3.14.6-slim-bookworm@sha256:4c92ffcde4dd6f1ff72a24518f49fd4990b27134987dfa31a733badde66df9f8 AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app

COPY requirements-linux.lock ./
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes -r requirements-linux.lock \
    && python -m pip check \
    && groupadd --gid 10001 midori \
    && useradd --uid 10001 --gid midori --no-create-home midori

COPY app ./app
COPY alembic ./alembic
COPY alembic.ini ./
RUN mkdir -p /app/uploads && chown midori:midori /app/uploads
USER midori
EXPOSE 8000
CMD ["python", "-m", "app.management.container", "serve"]

FROM runtime AS checks
USER root
COPY requirements-dev-linux.lock ./
RUN python -m pip install --no-cache-dir --only-binary=:all: --require-hashes -r requirements-dev-linux.lock \
    && python -m pip check
COPY pyproject.toml README.md .python-version openapi.json ./
COPY scripts ./scripts
COPY tests ./tests
ENV RUFF_CACHE_DIR=/tmp/ruff-cache \
    MYPY_CACHE_DIR=/tmp/mypy-cache
USER midori
CMD ["python", "-m", "app.management.container", "check"]
