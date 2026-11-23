import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";

const app = new cdk.App();
const stack = new cdk.Stack(app, "DataStack");
new ec2.Volume(stack, "DataVolume", { availabilityZone: "us-east-1a", size: cdk.Size.gibibytes(100), volumeType: ec2.EbsDeviceVolumeType.GP2 });
// Scratch volume left over from a migration
new ec2.CfnVolume(stack, "OrphanVolume", { availabilityZone: "us-east-1a", size: 50, volumeType: "gp2" });
new ec2.CfnEIP(stack, "SpareIp", { domain: "vpc" });
app.synth();
