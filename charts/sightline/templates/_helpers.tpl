{{/* vim: set filetype=mustache: */}}
{{- define "sightline.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "sightline.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "sightline.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "sightline.labels" -}}
helm.sh/chart: {{ include "sightline.chart" . }}
{{ include "sightline.selectorLabels" . }}
app.kubernetes.io/version: {{ (.Values.image.tag | default .Chart.AppVersion) | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "sightline.selectorLabels" -}}
app.kubernetes.io/name: {{ include "sightline.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "sightline.componentLabels" -}}
{{ include "sightline.labels" . }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{- define "sightline.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "sightline.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{- define "sightline.secretName" -}}
{{- if .Values.existingSecret }}
{{- .Values.existingSecret }}
{{- else }}
{{- include "sightline.fullname" . }}
{{- end }}
{{- end }}

{{- define "sightline.image" -}}
{{- $tag := .Values.image.tag | default .Chart.AppVersion }}
{{- printf "%s:%s" .Values.image.repository $tag }}
{{- end }}

{{- define "sightline.postgresName" -}}
{{- printf "%s-postgres" (include "sightline.fullname" .) }}
{{- end }}

{{- define "sightline.allowHosts" -}}
{{- $h := .Values.awsEndpointAllowHosts }}
{{- if kindIs "string" $h }}
{{- $h }}
{{- else }}
{{- join "," $h }}
{{- end }}
{{- end }}

{{- define "sightline.validate" -}}
{{- if not .Values.existingSecret }}
  {{- if not .Values.secrets.apiSecret }}
    {{- fail "Set existingSecret (preferred) or secrets.apiSecret and secrets.encryptionKey. See docs/deploy-kubernetes.md." }}
  {{- end }}
  {{- if not .Values.secrets.encryptionKey }}
    {{- fail "Set secrets.encryptionKey (openssl rand -base64 32) or existingSecret." }}
  {{- end }}
  {{- if and .Values.pricingSync.cronJob.enabled (not .Values.secrets.cronSecret) }}
    {{- fail "pricingSync.cronJob needs secrets.cronSecret (32+ random characters) or existingSecret with a cron-secret key." }}
  {{- end }}
  {{- if and .Values.postgresql.enabled (not .Values.secrets.postgresPassword) }}
    {{- fail "Set secrets.postgresPassword (or existingSecret with a postgres-password key) when postgresql.enabled is true." }}
  {{- end }}
{{- end }}
{{- end }}
