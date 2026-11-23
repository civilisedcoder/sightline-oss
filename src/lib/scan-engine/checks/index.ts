import type { Check } from "../types";
import { accessAnalyzerCheck } from "./access-analyzer";
import { iamRootMfaCheck } from "./iam-root-mfa";
import { s3PublicAccessBlockCheck } from "./s3-public-access-block";
import { unattachedEbsVolumesCheck } from "./unattached-ebs-volumes";
import { unassociatedElasticIpsCheck } from "./unassociated-elastic-ips";
import { idleNatGatewaysCheck } from "./idle-nat-gateways";
import { idleApplicationLoadBalancersCheck } from "./idle-application-load-balancers";
import { RDS_CHECKS } from "./rds";
import { ECS_CHECKS } from "./ecs";
import { EKS_CHECKS } from "./eks";
import { EC2_CHECKS } from "./ec2";
import { ebsGp2VolumesCheck } from "./ebs-gp2";
import { logRetentionCheck } from "./log-retention";

/** Registry of pluggable read-only posture checks (security + cost). */
export const CHECKS: Check[] = [
  accessAnalyzerCheck,
  s3PublicAccessBlockCheck,
  iamRootMfaCheck,
  unattachedEbsVolumesCheck,
  unassociatedElasticIpsCheck,
  idleNatGatewaysCheck,
  idleApplicationLoadBalancersCheck,
  ...RDS_CHECKS,
  ...ECS_CHECKS,
  ...EKS_CHECKS,
  ...EC2_CHECKS,
  ebsGp2VolumesCheck,
  logRetentionCheck,
];

export {
  accessAnalyzerCheck,
  s3PublicAccessBlockCheck,
  iamRootMfaCheck,
  unattachedEbsVolumesCheck,
  unassociatedElasticIpsCheck,
  idleNatGatewaysCheck,
  idleApplicationLoadBalancersCheck,
};
export { RDS_CHECKS, ECS_CHECKS, EKS_CHECKS, EC2_CHECKS, ebsGp2VolumesCheck, logRetentionCheck };
