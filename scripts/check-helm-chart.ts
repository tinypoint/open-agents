import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";

const chartRoot = join(process.cwd(), "deploy", "helm", "open-agents");
const requiredFiles = [
  "Chart.yaml",
  "values.yaml",
  "values.schema.json",
  "README.md",
  "templates/_helpers.tpl",
  "templates/deployment.yaml",
  "templates/service.yaml",
  "templates/ingress.yaml",
  "templates/serviceaccount.yaml",
  "templates/configmap.yaml",
  "templates/pdb.yaml",
  "templates/hpa.yaml",
  "templates/networkpolicy.yaml",
  "templates/migrations.yaml",
  "templates/NOTES.txt",
];

function read(relativePath: string): string {
  const path = join(chartRoot, relativePath);
  if (!existsSync(path)) {
    throw new Error(`Required Helm chart file is missing: ${relativePath}`);
  }
  return readFileSync(path, "utf8");
}

function requireText(source: string, expected: string, label: string): void {
  if (!source.includes(expected)) {
    throw new Error(`${label} is missing required text: ${expected}`);
  }
}

for (const file of requiredFiles) {
  read(file);
}

const values = read("values.yaml");
const schema = JSON.parse(read("values.schema.json")) as {
  definitions?: { image?: { properties?: { tag?: { not?: unknown } } } };
};
const deployment = read("templates/deployment.yaml");
const migrations = read("templates/migrations.yaml");
const configMap = read("templates/configmap.yaml");
const networkPolicy = read("templates/networkpolicy.yaml");
const chartReadme = read("README.md");
const kindValues = readFileSync(
  join(process.cwd(), "deploy", "kind", "values.yaml"),
  "utf8",
);
const templates = requiredFiles
  .filter((file) => file.startsWith("templates/"))
  .map(read)
  .join("\n");

if (/^kind:\s*Secret\s*$/m.test(templates)) {
  throw new Error("The chart must never render a Kubernetes Secret");
}
requireText(values, "existingSecret: open-agents-secrets", "values.yaml");
requireText(JSON.stringify(schema), '"latest"', "image tag schema");
if (!schema.definitions?.image?.properties?.tag?.not) {
  throw new Error("Image schema must reject disallowed tags");
}
if (/tag:\s*["']?latest["']?/i.test(values)) {
  throw new Error("Default image tags must not use latest");
}
if (values.includes("K8S_SMOKE_TOKEN")) {
  throw new Error(
    "Default chart values must not enable the internal smoke API",
  );
}
requireText(kindValues, "name: K8S_SMOKE_TOKEN", "kind smoke values");
requireText(kindValues, "enabled: false", "kind smoke HPA override");

for (const secretName of [
  "POSTGRES_URL",
  "WORKFLOW_POSTGRES_URL",
  "REDIS_URL",
  "BETTER_AUTH_SECRET",
  "AI_GATEWAY_API_KEY",
  "VERCEL_SANDBOX_ACCESS_TOKEN",
  "VERCEL_OIDC_TOKEN",
  "GITHUB_APP_PRIVATE_KEY",
]) {
  if (configMap.includes(secretName)) {
    throw new Error(`Sensitive key leaked into ConfigMap: ${secretName}`);
  }
}
requireText(values, "authMode: accessToken", "Sandbox auth defaults");
requireText(templates, "optional: true", "optional integration secret refs");
requireText(
  templates,
  'eq .Values.sandbox.authMode "accessToken"',
  "Sandbox auth rendering",
);

for (const invariant of [
  "maxUnavailable: 0",
  "automountServiceAccountToken: false",
  "startupProbe:",
  "readinessProbe:",
  "livenessProbe:",
  "preStop:",
  "terminationGracePeriodSeconds:",
  "mountPath: /tmp",
  "mountPath: /app/apps/web/.next/cache",
  "podAntiAffinity:",
  "topologySpreadConstraints:",
  "fieldPath: metadata.name",
  "fieldPath: metadata.namespace",
  "fieldPath: metadata.uid",
]) {
  requireText(deployment, invariant, "Deployment");
}
for (const invariant of [
  "runAsNonRoot: true",
  "readOnlyRootFilesystem: true",
  "allowPrivilegeEscalation: false",
  "seccompProfile:",
  "capabilities:",
  "- ALL",
]) {
  requireText(values, invariant, "security defaults");
}
if (templates.includes("initContainers:")) {
  throw new Error("Database migrations must not run as init containers");
}

for (const invariant of [
  "helm.sh/hook: pre-install,pre-upgrade",
  'helm.sh/hook-weight: "-20"',
  'helm.sh/hook-weight: "-10"',
  "before-hook-creation,hook-succeeded",
  "backoffLimit:",
  "ttlSecondsAfterFinished:",
  "- app",
  "- workflow",
]) {
  requireText(migrations, invariant, "migration Jobs");
}
if (
  migrations.indexOf('helm.sh/hook-weight: "-20"') >
  migrations.indexOf('helm.sh/hook-weight: "-10"')
) {
  throw new Error(
    "Application migration must render before Workflow bootstrap",
  );
}

requireText(
  networkPolicy,
  'eq .Values.networkPolicy.egressMode "append"',
  "NetworkPolicy",
);
requireText(
  chartReadme,
  "cannot restrict traffic by domain name",
  "chart README",
);
requireText(chartReadme, "No sticky-session", "chart README");
requireText(chartReadme, "Multi-replica failover smoke", "chart README");
requireText(values, "serviceName: open-agents", "structured logging defaults");
requireText(
  values,
  "readinessFailureLogThrottleSeconds: 60",
  "readiness logging defaults",
);

const helmVersion = spawnSync("helm", ["version", "--short"], {
  encoding: "utf8",
});
if (
  helmVersion.error &&
  "code" in helmVersion.error &&
  helmVersion.error.code === "ENOENT"
) {
  console.log("Helm is unavailable; template source constraints passed");
} else {
  if (helmVersion.status !== 0) {
    throw new Error(`Unable to execute Helm: ${helmVersion.stderr}`);
  }

  const accessTokenValues = [
    "--set",
    "sandbox.teamId=team_test",
    "--set",
    "sandbox.projectId=project_test",
  ];
  const lint = spawnSync("helm", ["lint", chartRoot, ...accessTokenValues], {
    encoding: "utf8",
  });
  if (lint.status !== 0) {
    throw new Error(`helm lint failed:\n${lint.stdout}\n${lint.stderr}`);
  }

  const rendered = spawnSync(
    "helm",
    ["template", "open-agents", chartRoot, ...accessTokenValues],
    { encoding: "utf8" },
  );
  if (rendered.status !== 0) {
    throw new Error(`helm template failed:\n${rendered.stderr}`);
  }
  requireText(rendered.stdout, "kind: Deployment", "rendered chart");
  requireText(
    rendered.stdout,
    "kind: HorizontalPodAutoscaler",
    "rendered chart",
  );
  requireText(rendered.stdout, "kind: Job", "rendered chart");
  requireText(
    rendered.stdout,
    "name: VERCEL_SANDBOX_ACCESS_TOKEN",
    "access-token chart",
  );
  requireText(rendered.stdout, "VERCEL_SANDBOX_TEAM_ID", "access-token chart");
  if (rendered.stdout.includes("name: VERCEL_OIDC_TOKEN")) {
    throw new Error("Access-token mode must not inject VERCEL_OIDC_TOKEN");
  }

  const oidcRendered = spawnSync(
    "helm",
    [
      "template",
      "open-agents-oidc",
      chartRoot,
      "--set",
      "sandbox.authMode=oidc",
    ],
    { encoding: "utf8" },
  );
  if (oidcRendered.status !== 0) {
    throw new Error(`OIDC helm template failed:\n${oidcRendered.stderr}`);
  }
  requireText(oidcRendered.stdout, "name: VERCEL_OIDC_TOKEN", "OIDC chart");
  if (oidcRendered.stdout.includes("name: VERCEL_SANDBOX_ACCESS_TOKEN")) {
    throw new Error("OIDC mode must not inject Sandbox access credentials");
  }

  const kindRendered = spawnSync(
    "helm",
    [
      "template",
      "smoke",
      chartRoot,
      "--namespace",
      "open-agents-smoke",
      "--values",
      join(process.cwd(), "deploy", "kind", "values.yaml"),
    ],
    { encoding: "utf8" },
  );
  if (kindRendered.status !== 0) {
    throw new Error(`kind smoke helm template failed:\n${kindRendered.stderr}`);
  }
  requireText(kindRendered.stdout, "replicas: 3", "kind smoke chart");
  requireText(kindRendered.stdout, "name: K8S_SMOKE_TOKEN", "kind smoke chart");
  if (kindRendered.stdout.includes("kind: HorizontalPodAutoscaler")) {
    throw new Error("kind smoke chart must disable the HPA");
  }

  const kubeconformVersion = spawnSync("kubeconform", ["-v"], {
    encoding: "utf8",
  });
  if (
    kubeconformVersion.error &&
    "code" in kubeconformVersion.error &&
    kubeconformVersion.error.code === "ENOENT"
  ) {
    console.log("kubeconform is unavailable; helm lint/template passed");
  } else {
    const validation = spawnSync("kubeconform", ["-strict", "-summary"], {
      encoding: "utf8",
      input: `${rendered.stdout}\n---\n${oidcRendered.stdout}`,
    });
    if (validation.status !== 0) {
      throw new Error(
        `kubeconform failed:\n${validation.stdout}\n${validation.stderr}`,
      );
    }
  }
}

console.log("Helm chart checks passed");
