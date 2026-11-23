import { EC2Client, DescribeVolumesCommand, DescribeAddressesCommand } from "@aws-sdk/client-ec2";
import { ElasticLoadBalancingV2Client, DescribeLoadBalancersCommand } from "@aws-sdk/client-elastic-load-balancing-v2";
import { CloudWatchClient, ListMetricsCommand } from "@aws-sdk/client-cloudwatch";
import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { IAMClient, GetAccountSummaryCommand } from "@aws-sdk/client-iam";
import { OrganizationsClient, DescribeOrganizationCommand } from "@aws-sdk/client-organizations";
import { RDSClient, DescribeDBInstancesCommand } from "@aws-sdk/client-rds";
import { ECSClient, ListClustersCommand as EcsListClusters } from "@aws-sdk/client-ecs";
import { EKSClient, ListClustersCommand as EksListClusters } from "@aws-sdk/client-eks";
import { BedrockClient, ListFoundationModelsCommand, ListInferenceProfilesCommand } from "@aws-sdk/client-bedrock";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { logsApi } from "@/lib/scan-engine/logs-api";
import { AWS_PERMISSION_CATALOGUE, BEDROCK_PERMISSION_CATALOGUE, type ProbeDef } from "./probes";
import { awsConfig } from "@/lib/aws/endpoint";

function ceWindow() {
  const end = new Date();
  const start = new Date(end.getTime() - 3 * 86400_000);
  const d = (x: Date) => x.toISOString().slice(0, 10);
  return { Start: d(start), End: d(end) };
}

/** Real read-only calls (MaxResults kept tiny). */
export function awsProbeDefs(credentials: AwsCredentialProvider, region: string): ProbeDef[] {
  const opts = { region, credentials };
  const runs: Record<string, () => Promise<unknown>> = {
    ec2: async () => {
      const ec2 = new EC2Client(awsConfig(opts));
      await ec2.send(new DescribeVolumesCommand({ MaxResults: 5 }));
      await ec2.send(new DescribeAddressesCommand({}));
    },
    elb: () => new ElasticLoadBalancingV2Client(awsConfig(opts)).send(new DescribeLoadBalancersCommand({ PageSize: 1 })),
    cloudwatch: () => new CloudWatchClient(awsConfig(opts)).send(new ListMetricsCommand({ Namespace: "AWS/EC2" })),
    ce: () =>
      new CostExplorerClient(awsConfig({ region: "us-east-1", credentials })).send(
        new GetCostAndUsageCommand({ TimePeriod: ceWindow(), Granularity: "DAILY", Metrics: ["UnblendedCost"] })
      ),
    security: () => new IAMClient(awsConfig({ region: "us-east-1", credentials })).send(new GetAccountSummaryCommand({})),
    "containers-db": async () => {
      await new RDSClient(awsConfig(opts)).send(new DescribeDBInstancesCommand({ MaxRecords: 20 }));
      await new ECSClient(awsConfig(opts)).send(new EcsListClusters({ maxResults: 1 }));
      await new EKSClient(awsConfig(opts)).send(new EksListClusters({ maxResults: 1 }));
    },
    // DescribeLogGroups proves the check works; tags are optional, so only DescribeLogGroups gates the probe.
    logs: () => logsApi(region, credentials).describeLogGroups(),
    organizations: () => new OrganizationsClient(awsConfig({ region: "us-east-1", credentials })).send(new DescribeOrganizationCommand({})),
  };
  return AWS_PERMISSION_CATALOGUE.map((d) => ({ ...d, run: async () => void (await runs[d.id]!()) }));
}

export function bedrockProbeDefs(credentials: AwsCredentialProvider, region: string): ProbeDef[] {
  const opts = { region, credentials };
  const runs: Record<string, () => Promise<unknown>> = {
    "bedrock-models": () => new BedrockClient(awsConfig(opts)).send(new ListFoundationModelsCommand({})),
    "bedrock-profiles": () => new BedrockClient(awsConfig(opts)).send(new ListInferenceProfilesCommand({ maxResults: 1 })),
    "bedrock-metrics": () => new CloudWatchClient(awsConfig(opts)).send(new ListMetricsCommand({ Namespace: "AWS/Bedrock" })),
    "bedrock-ce": () =>
      new CostExplorerClient(awsConfig({ region: "us-east-1", credentials })).send(
        new GetCostAndUsageCommand({
          TimePeriod: ceWindow(),
          Granularity: "DAILY",
          Metrics: ["UnblendedCost"],
          Filter: { Dimensions: { Key: "SERVICE", Values: ["Amazon Bedrock"] } },
        })
      ),
  };
  return BEDROCK_PERMISSION_CATALOGUE.map((d) => ({ ...d, run: async () => void (await runs[d.id]!()) }));
}
