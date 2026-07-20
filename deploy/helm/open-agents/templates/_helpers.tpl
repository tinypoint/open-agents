{{- define "open-agents.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "open-agents.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name (include "open-agents.name" .) | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{- define "open-agents.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "open-agents.labels" -}}
helm.sh/chart: {{ include "open-agents.chart" . }}
{{ include "open-agents.selectorLabels" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "open-agents.selectorLabels" -}}
app.kubernetes.io/name: {{ include "open-agents.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "open-agents.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "open-agents.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{- define "open-agents.image" -}}
{{- if .digest }}{{ printf "%s@%s" .repository .digest }}{{ else }}{{ printf "%s:%s" .repository .tag }}{{ end }}
{{- end }}

{{- define "open-agents.secretEnv" -}}
- name: POSTGRES_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.postgresUrl }}
- name: WORKFLOW_POSTGRES_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.workflowPostgresUrl }}
- name: REDIS_URL
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.redisUrl }}
- name: BETTER_AUTH_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.betterAuthSecret }}
- name: AI_GATEWAY_API_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.aiGatewayApiKey }}
{{- if eq .Values.sandbox.authMode "accessToken" }}
- name: VERCEL_SANDBOX_ACCESS_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.vercelSandboxAccessToken }}
{{- else }}
- name: VERCEL_OIDC_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.vercelOidcToken }}
{{- end }}
- name: VERCEL_APP_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.vercelAppClientSecret }}
      optional: true
- name: GITHUB_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.githubClientSecret }}
      optional: true
- name: GITHUB_APP_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.githubAppId }}
      optional: true
- name: GITHUB_APP_PRIVATE_KEY
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.githubAppPrivateKey }}
      optional: true
- name: GITHUB_WEBHOOK_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.githubWebhookSecret }}
      optional: true
- name: NEXT_PUBLIC_VERCEL_APP_CLIENT_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.nextPublicVercelAppClientId }}
      optional: true
- name: NEXT_PUBLIC_GITHUB_CLIENT_ID
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.nextPublicGithubClientId }}
      optional: true
- name: NEXT_PUBLIC_GITHUB_APP_SLUG
  valueFrom:
    secretKeyRef:
      name: {{ .Values.secret.existingSecret }}
      key: {{ .Values.secret.keys.nextPublicGithubAppSlug }}
      optional: true
{{- end }}
