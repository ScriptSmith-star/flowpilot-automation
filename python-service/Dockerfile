# syntax=docker/dockerfile:1
FROM python:3.11-slim AS runtime
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY flowpilot_analytics ./flowpilot_analytics
ENV PYTHONUNBUFFERED=1 FLOWPILOT_DB=/data/flowpilot.db
EXPOSE 8000
CMD ["uvicorn", "flowpilot_analytics.app:app", "--host", "0.0.0.0", "--port", "8000"]
