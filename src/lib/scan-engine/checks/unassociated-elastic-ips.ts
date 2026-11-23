import {
  EC2Client,
  DescribeAddressesCommand,
  type Address,
} from "@aws-sdk/client-ec2";
import type { Check, Finding, ScanContext } from "../types";
import { tagsToRecord } from "../tags";
import { FIXTURE_FINDINGS } from "../fixtures";
import {
  clientOpts,
  isAccessDenied,
  permissionFailureFinding,
} from "../aws-client";
import { awsConfig } from "@/lib/aws/endpoint";

export const UNASSOCIATED_EIP_CHECK_ID = "ec2.unassociated-elastic-ips";

export const UNASSOCIATED_EIP_ACTIONS = ["ec2:DescribeAddresses"] as const;

export function findingsForUnassociatedAddresses(
  addresses: Address[],
  region: string,
  accountId: string,
  checkId: string
): Finding[] {
  return addresses
    .filter((a) => !a.AssociationId && (a.PublicIp || a.AllocationId))
    .map((a) => {
      const alloc = a.AllocationId ?? a.PublicIp ?? "unknown";
      const publicIp = a.PublicIp ?? "unknown";
      return {
        id: `eip-unassoc-${alloc}`,
        title: `Unassociated Elastic IP: ${publicIp}`,
        severity: "medium" as const,
        pillar: "cost" as const,
        resourceArn: a.AllocationId
          ? `arn:aws:ec2:${region}:${accountId}:elastic-ip/${a.AllocationId}`
          : undefined,
        resourceType: "AWS::EC2::EIP",
        region,
        accountId,
        evidence: {
          summary: `Elastic IP ${publicIp} (allocation ${alloc}) has no AssociationId. Public IPv4 addresses are billed hourly whether in use or idle.`,
          raw: {
            PublicIp: a.PublicIp,
            AllocationId: a.AllocationId,
            Domain: a.Domain,
            NetworkBorderGroup: a.NetworkBorderGroup,
          },
        },
        tags: tagsToRecord(a.Tags),
        fixGuidance:
          "Associate the address with an instance or network interface you still need, or release it if unused. Sightline does not release addresses.",
        status: "open" as const,
        checkId,
      };
    });
}

/**
 * Read-only: Elastic IP addresses with no AssociationId (not attached).
 */
export const unassociatedElasticIpsCheck: Check = {
  id: UNASSOCIATED_EIP_CHECK_ID,
  name: "Unassociated Elastic IPs",
  pillar: "cost",
  scope: "regional",
  description:
    "Lists Elastic IP addresses that are not associated with an instance or network interface (read-only).",

  async run(ctx: ScanContext): Promise<Finding[]> {
    if (ctx.useFixtures) {
      return FIXTURE_FINDINGS.filter((f) => f.checkId === this.id);
    }

    const region = ctx.region;
    const accountId = ctx.accountId ?? "unknown";
    const ec2 = new EC2Client(awsConfig(clientOpts(region, ctx.credentials)));

    try {
      const res = await ec2.send(new DescribeAddressesCommand({}));
      return findingsForUnassociatedAddresses(
        res.Addresses ?? [],
        region,
        accountId,
        this.id
      );
    } catch (err) {
      if (isAccessDenied(err)) {
        return [
          permissionFailureFinding({
            checkId: this.id,
            name: this.name,
            pillar: "cost",
            region,
            accountId,
            err,
            requiredActions: [...UNASSOCIATED_EIP_ACTIONS],
          }),
        ];
      }
      throw err;
    }
  },
};
