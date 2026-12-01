#!/usr/bin/env bash
# Seeds idle/waste resources into a LOCAL Floci emulator only (http://localhost:4566).
# Never touches real AWS: dummy credentials, explicit --endpoint-url, and a dead
# HTTPS proxy so any accidental request to *.amazonaws.com fails closed.
set -euo pipefail
EP="${FLOCI_ENDPOINT:-http://localhost:4566}"
case "$EP" in http://localhost:*|http://127.0.0.1:*) ;; *) echo "refusing non-local endpoint $EP" >&2; exit 2;; esac
unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_SESSION_TOKEN
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true
export HTTPS_PROXY=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9 NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1
a() { aws --endpoint-url "$EP" --output text "$@"; }
OUT="${1:-/tmp/sightline-floci-seed.env}"
: > "$OUT"
now=$(date -u +%s)
metric() { # region namespace name dimName dimValue value [points] [stepSeconds]
  local n=${7:-36} step=${8:-300} f; f=$(mktemp)
  python3 - "$2" "$3" "$4" "$5" "$6" "$n" "$step" "$now" > "$f" <<'PY'
import json, sys, datetime
ns, name, dn, dv, val, n, step, now = sys.argv[1:9]
pts = [{"MetricName": name, "Dimensions": [{"Name": dn, "Value": dv}], "Value": float(val),
        "Timestamp": datetime.datetime.fromtimestamp(int(now) - (i + 1) * int(step), datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")} for i in range(int(n))]
print(json.dumps(pts))
PY
  a --region "$1" cloudwatch put-metric-data --namespace "$2" --metric-data "file://$f"; rm -f "$f"
}
for R in us-east-1 eu-west-2; do
  P=${R//-/_}
  # Idle instance: 3 h of 5-minute CPU/network datapoints near zero (short-lookback mode).
  i=$(a --region $R ec2 run-instances --image-id ami-12345678 --instance-type m5.large --count 1 --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=floci-idle}]' --query 'Instances[0].InstanceId')
  az=$(a --region $R ec2 describe-instances --instance-ids "$i" --query 'Reservations[0].Instances[0].Placement.AvailabilityZone')
  metric $R AWS/EC2 CPUUtilization InstanceId "$i" 0.5
  metric $R AWS/EC2 NetworkIn InstanceId "$i" 10
  metric $R AWS/EC2 NetworkOut InstanceId "$i" 10
  # Unattached volume (waste) and an attached gp2 volume (gp2 -> gp3).
  v=$(a --region $R ec2 create-volume --availability-zone ${R}a --size 100 --volume-type gp2 --query VolumeId)
  g=$(a --region $R ec2 create-volume --availability-zone $az --size 500 --volume-type gp2 --query VolumeId)
  a --region $R ec2 attach-volume --volume-id "$g" --instance-id "$i" --device /dev/sdf >/dev/null
  e=$(a --region $R ec2 allocate-address --domain vpc --query AllocationId)
  vpc=$(a --region $R ec2 create-vpc --cidr-block 10.9.0.0/16 --query Vpc.VpcId)
  sn=$(a --region $R ec2 create-subnet --vpc-id $vpc --cidr-block 10.9.1.0/24 --query Subnet.SubnetId)
  ne=$(a --region $R ec2 allocate-address --domain vpc --query AllocationId)
  nat=$(a --region $R ec2 create-nat-gateway --subnet-id $sn --allocation-id $ne --query NatGateway.NatGatewayId)
  for m in BytesOutToDestination BytesInFromSource; do metric $R AWS/NATGateway $m NatGatewayId "$nat" 0; done
  a --region $R rds create-db-instance --db-instance-identifier floci-idle-db --db-instance-class db.m5.large --engine postgres --master-username sl --master-user-password 'FlociOnly-123' --allocated-storage 50 --query DBInstance.DBInstanceIdentifier >/dev/null
  metric $R AWS/RDS DatabaseConnections DBInstanceIdentifier floci-idle-db 0
  metric $R AWS/RDS CPUUtilization DBInstanceIdentifier floci-idle-db 1
  a --region $R logs create-log-group --log-group-name /floci/never-expire
  a --region $R logs create-log-stream --log-group-name /floci/never-expire --log-stream-name s1
  a --region $R logs put-log-events --log-group-name /floci/never-expire --log-stream-name s1 --log-events "timestamp=$((now*1000)),message=sightline-floci-seed" >/dev/null
  a --region $R logs create-log-group --log-group-name /floci/has-retention
  a --region $R logs put-retention-policy --log-group-name /floci/has-retention --retention-in-days 14
  printf '%s\n' "${P}_INSTANCE=$i" "${P}_VOLUME=$v" "${P}_GP2=$g" "${P}_EIP=$e" "${P}_NAT=$nat" >> "$OUT"
done
# KMS key for encryption at rest, with rotation on.
k=$(a --region us-east-1 kms create-key --description sightline-floci --query KeyMetadata.KeyId)
a --region us-east-1 kms enable-key-rotation --key-id "$k"
k2=$(a --region us-east-1 kms create-key --description sightline-floci-next --query KeyMetadata.KeyId)
# Customer role with ExternalId trust (STS AssumeRole).
cat > /tmp/sl-trust.json <<J
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::000000000000:root"},"Action":"sts:AssumeRole","Condition":{"StringEquals":{"sts:ExternalId":"floci-external-id-1234"}}}]}
J
a iam create-role --role-name SightlineReadOnly --assume-role-policy-document file:///tmp/sl-trust.json --query Role.Arn >/dev/null
# Least privilege: the role gets exactly the published customer policy.
a iam put-role-policy --role-name SightlineReadOnly --policy-name sightline-read-only --policy-document "file://$(dirname "$0")/../../docs/saas-customer-permissions.json"
a iam create-role --role-name SightlinePlan --assume-role-policy-document file:///tmp/sl-trust.json --query Role.Arn >/dev/null
a iam put-role-policy --role-name SightlinePlan --policy-name plan-read-only --policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["ec2:Describe*","sts:GetCallerIdentity"],"Resource":"*"}]}'
# Organizations: org + one member account.
a organizations create-organization --feature-set ALL >/dev/null 2>&1 || true
a organizations create-account --email member@example.invalid --account-name floci-member >/dev/null
# CUR bucket + Glue/Athena.
a s3api create-bucket --bucket sightline-floci-cur >/dev/null
a s3api create-bucket --bucket sightline-floci-athena-results >/dev/null
# One bucket with public access NOT blocked (s3.public-access-block should flag only this one).
a s3api create-bucket --bucket sightline-floci-public >/dev/null
a s3api put-public-access-block --bucket sightline-floci-public --public-access-block-configuration BlockPublicAcls=false,IgnorePublicAcls=false,BlockPublicPolicy=false,RestrictPublicBuckets=false
# A budget for the Budgets view.
a budgets create-budget --account-id 000000000000 --budget 'BudgetName=floci-monthly,BudgetLimit={Amount=100,Unit=USD},TimeUnit=MONTHLY,BudgetType=COST' >/dev/null
# Bedrock model invocation logs in S3 (yesterday, UTC), plus objects the role must NOT read.
LB=sightline-floci-bedrock-logs
a s3api create-bucket --bucket $LB >/dev/null
day=$(date -u -d "@$((now - 86400))" +%Y/%m/%d); ts=$(date -u -d "@$((now - 86400))" +%Y-%m-%dT12:00:00Z)
root="bedrock/AWSLogs/000000000000/BedrockModelInvocationLogs/us-east-1/$day"
lf=$(mktemp)
python3 - "$ts" > "$lf" <<'PY'
import json, sys
ts = sys.argv[1]
def rec(model, meta, inp, out, arn):
    return json.dumps({"schemaType": "ModelInvocationLog", "schemaVersion": "1.0", "timestamp": ts, "accountId": "000000000000",
        "region": "us-east-1", "requestId": "floci", "operation": "Converse", "modelId": model, "identity": {"arn": arn},
        **({"requestMetadata": meta} if meta else {}),
        "input": {"inputTokenCount": inp, "inputBodyJson": {"messages": [{"content": "FLOCI-PROMPT-SECRET"}]}},
        "output": {"outputTokenCount": out, "outputBodyJson": {"text": "FLOCI-PROMPT-SECRET"}}})
print("\n".join([
    rec("anthropic.claude-sonnet-4-6-v1:0", {"team": "search"}, 3000, 1000, "arn:aws:sts::000000000000:assumed-role/app-role/worker-1"),
    rec("us.anthropic.claude-sonnet-4-6-v1:0", {"team": "support"}, 1000, 3000, "arn:aws:iam::000000000000:user/alice"),
]))
PY
gzip -c "$lf" > "$lf.gz"
a s3api put-object --bucket $LB --key "$root/12/floci-1.json.gz" --body "$lf.gz" >/dev/null
a s3api put-object --bucket $LB --key "$root/data/large-body.json" --body "$lf" >/dev/null
a s3api put-object --bucket $LB --key "unrelated/private.json" --body "$lf" >/dev/null
rm -f "$lf" "$lf.gz"
# Same statements as the BedrockInvocationLogBucket / bedrock_invocation_log_bucket template option.
cat > /tmp/sl-bedrock-logs-policy.json <<J
{"Version":"2012-10-17","Statement":[
 {"Sid":"BedrockInvocationLoggingConfigRead","Effect":"Allow","Action":["bedrock:GetModelInvocationLoggingConfiguration"],"Resource":"*"},
 {"Sid":"BedrockInvocationLogsList","Effect":"Allow","Action":["s3:ListBucket"],"Resource":"arn:aws:s3:::$LB","Condition":{"StringLike":{"s3:prefix":"*AWSLogs/000000000000/BedrockModelInvocationLogs/*"}}},
 {"Sid":"BedrockInvocationLogsRead","Effect":"Allow","Action":["s3:GetObject"],"Resource":"arn:aws:s3:::$LB/*AWSLogs/000000000000/BedrockModelInvocationLogs/*"},
 {"Sid":"NeverReadLargeBodyObjects","Effect":"Deny","Action":["s3:GetObject"],"Resource":"arn:aws:s3:::$LB/*BedrockModelInvocationLogs/*/data/*"}]}
J
a iam put-role-policy --role-name SightlineReadOnly --policy-name SightlineBedrockInvocationLogsRead --policy-document file:///tmp/sl-bedrock-logs-policy.json
printf '%s\n' "BEDROCK_LOG_BUCKET=$LB" "BEDROCK_LOG_ROOT=$root" >> "$OUT"
# Network flow cost: a VPC with one NAT gateway shared by two AZs, three ENIs, a flow log to S3
# and one delivered .log.gz object (two days ago, inside the default window), plus objects the
# role must NOT read. The role gets the deploy/in-account/network-flow policy statements, except that
# logs:StartQuery is on "*": Floci doesn't match log-group ARNs for StartQuery (the real template scopes it).
FB=sightline-floci-flow-logs
a s3api create-bucket --bucket $FB >/dev/null
nv=$(a --region us-east-1 ec2 create-vpc --cidr-block 10.40.0.0/16 --query Vpc.VpcId)
npa=$(a --region us-east-1 ec2 create-subnet --vpc-id $nv --cidr-block 10.40.0.0/24 --availability-zone us-east-1a --query Subnet.SubnetId)
nsa=$(a --region us-east-1 ec2 create-subnet --vpc-id $nv --cidr-block 10.40.10.0/24 --availability-zone us-east-1a --query Subnet.SubnetId)
nsb=$(a --region us-east-1 ec2 create-subnet --vpc-id $nv --cidr-block 10.40.11.0/24 --availability-zone us-east-1b --query Subnet.SubnetId)
nig=$(a --region us-east-1 ec2 create-internet-gateway --query InternetGateway.InternetGatewayId)
a --region us-east-1 ec2 attach-internet-gateway --internet-gateway-id $nig --vpc-id $nv
nep=$(a --region us-east-1 ec2 allocate-address --domain vpc --query AllocationId)
nnat=$(a --region us-east-1 ec2 create-nat-gateway --subnet-id $npa --allocation-id $nep --query NatGateway.NatGatewayId)
nrt=$(a --region us-east-1 ec2 create-route-table --vpc-id $nv --query RouteTable.RouteTableId)
a --region us-east-1 ec2 create-route --route-table-id $nrt --destination-cidr-block 0.0.0.0/0 --nat-gateway-id $nnat >/dev/null
a --region us-east-1 ec2 associate-route-table --route-table-id $nrt --subnet-id $nsa >/dev/null
a --region us-east-1 ec2 associate-route-table --route-table-id $nrt --subnet-id $nsb >/dev/null
ena=$(a --region us-east-1 ec2 create-network-interface --subnet-id $nsa --private-ip-address 10.40.10.10 --description floci-api-a --query NetworkInterface.NetworkInterfaceId)
enb=$(a --region us-east-1 ec2 create-network-interface --subnet-id $nsb --private-ip-address 10.40.11.10 --description floci-api-b --query NetworkInterface.NetworkInterfaceId)
endb=$(a --region us-east-1 ec2 create-network-interface --subnet-id $nsa --private-ip-address 10.40.10.50 --description RDSNetworkInterface --query NetworkInterface.NetworkInterfaceId)
FMT='${version} ${account-id} ${interface-id} ${srcaddr} ${dstaddr} ${bytes} ${start} ${action} ${log-status} ${flow-direction}'
a --region us-east-1 ec2 create-flow-logs --resource-type VPC --resource-ids $nv --traffic-type ALL --log-destination-type s3 --log-destination "arn:aws:s3:::$FB" --log-format "$FMT" >/dev/null
fday=$(date -u -d "@$((now - 2 * 86400))" +%Y/%m/%d); fts=$(date -u -d "$(date -u -d "@$((now - 2 * 86400))" +%Y-%m-%d) 12:00:00" +%s)
froot="AWSLogs/000000000000/vpcflowlogs/us-east-1/$fday"
ff=$(mktemp)
G=1073741824
{
  echo "version account-id interface-id srcaddr dstaddr bytes start action log-status flow-direction"
  echo "5 000000000000 $ena 52.216.10.10 10.40.10.10 $((40 * G)) $fts ACCEPT OK ingress"
  echo "5 000000000000 $enb 52.216.10.10 10.40.11.10 $((20 * G)) $fts ACCEPT OK ingress"
  echo "5 000000000000 $enb 10.40.11.10 10.40.10.50 $((10 * G)) $fts ACCEPT OK egress"
  echo "5 000000000000 $endb 10.40.11.10 10.40.10.50 $((10 * G)) $fts ACCEPT OK ingress"
  echo "5 000000000000 $ena 10.40.10.10 10.40.10.50 $((5 * G)) $fts ACCEPT OK egress"
  echo "5 000000000000 $enb 10.40.11.10 198.51.100.7 $((3 * G)) $fts REJECT OK egress"
} > "$ff"
gzip -c "$ff" > "$ff.gz"
a s3api put-object --bucket $FB --key "$froot/000000000000_vpcflowlogs_us-east-1_fl-floci_$(date -u -d "@$fts" +%Y%m%dT%H%MZ)_hash.log.gz" --body "$ff.gz" >/dev/null
a s3api put-object --bucket $FB --key "AWSLogs/111111111111/vpcflowlogs/us-east-1/$fday/other-account.log.gz" --body "$ff.gz" >/dev/null
a s3api put-object --bucket $FB --key "unrelated/private.log.gz" --body "$ff.gz" >/dev/null
rm -f "$ff" "$ff.gz"
# CloudWatch Logs delivery of the same format (for the Logs Insights path).
a --region us-east-1 logs create-log-group --log-group-name /floci/vpc-flow-logs
a --region us-east-1 logs create-log-stream --log-group-name /floci/vpc-flow-logs --log-stream-name "$ena-all"
a --region us-east-1 logs put-log-events --log-group-name /floci/vpc-flow-logs --log-stream-name "$ena-all" --log-events "timestamp=$((fts*1000)),message=5 000000000000 $ena 52.216.10.10 10.40.10.10 1024 $fts ACCEPT OK ingress" >/dev/null
cat > /tmp/sl-network-flow-policy.json <<J
{"Version":"2012-10-17","Statement":[
 {"Sid":"NetworkTopologyRead","Effect":"Allow","Action":["ec2:DescribeNetworkInterfaces","ec2:DescribeSubnets","ec2:DescribeRouteTables","ec2:DescribeNatGateways","ec2:DescribeVpcEndpoints","ec2:DescribeFlowLogs","ec2:DescribeManagedPrefixLists","ec2:GetManagedPrefixListEntries"],"Resource":"*"},
 {"Sid":"FlowLogsInsightsQuery","Effect":"Allow","Action":"logs:StartQuery","Resource":"*"},
 {"Sid":"FlowLogsInsightsResults","Effect":"Allow","Action":["logs:GetQueryResults","logs:StopQuery"],"Resource":"*"},
 {"Sid":"FlowLogsList","Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::$FB","Condition":{"StringLike":{"s3:prefix":["*AWSLogs/000000000000/vpcflowlogs/*","*AWSLogs/aws-account-id=000000000000/aws-service=vpcflowlogs/*"]}}},
 {"Sid":"FlowLogsRead","Effect":"Allow","Action":"s3:GetObject","Resource":["arn:aws:s3:::$FB/*AWSLogs/000000000000/vpcflowlogs/*","arn:aws:s3:::$FB/*AWSLogs/aws-account-id=000000000000/aws-service=vpcflowlogs/*"]},
 {"Sid":"FlowLogsBucketLocation","Effect":"Allow","Action":"s3:GetBucketLocation","Resource":"arn:aws:s3:::$FB"}]}
J
a iam put-role-policy --role-name SightlineReadOnly --policy-name SightlineNetworkFlowRead --policy-document file:///tmp/sl-network-flow-policy.json
# Same trust, base customer policy only: proves the network-flow statements are what grants the extra reads.
a iam create-role --role-name SightlineBaseOnly --assume-role-policy-document file:///tmp/sl-trust.json --query Role.Arn >/dev/null
a iam put-role-policy --role-name SightlineBaseOnly --policy-name sightline-read-only --policy-document "file://$(dirname "$0")/../../docs/saas-customer-permissions.json"
printf '%s\n' "FLOW_BUCKET=$FB" "FLOW_VPC=$nv" "FLOW_NAT=$nnat" "FLOW_RT=$nrt" "FLOW_ENI_A=$ena" "FLOW_ENI_B=$enb" "FLOW_ENI_DB=$endb" "FLOW_DAY=$fday" "FLOW_POLICY=/tmp/sl-network-flow-policy.json" >> "$OUT"
printf '%s\n' "KMS_KEY=$k" "KMS_KEY_NEXT=$k2" >> "$OUT"
# RDS (and similar) may auto-create log groups with no retention. The logs-retention
# check should flag only the intentional /floci/never-expire group.
for R in us-east-1 eu-west-2; do
  aws --endpoint-url "$EP" --output text --region "$R" logs describe-log-groups --query 'logGroups[].logGroupName'     | tr '\t' '\n' | while IFS= read -r g; do
      [ -z "$g" ] || [ "$g" = "/floci/never-expire" ] && continue
      a --region "$R" logs put-retention-policy --log-group-name "$g" --retention-in-days 14 >/dev/null
    done
done
echo "seeded -> $OUT"
