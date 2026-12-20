FROM python:3.13-alpine

# Unprivileged user; the app only needs to read /proc, /sys and the host mounts.
RUN adduser -D -H -u 10001 status
COPY homelab_status.py /app/homelab_status.py
USER 10001
ENV PYTHONUNBUFFERED=1 STATUS_BIND=0.0.0.0 STATUS_PORT=8765
EXPOSE 8765
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8765/healthz || exit 1
ENTRYPOINT ["python3", "/app/homelab_status.py"]
