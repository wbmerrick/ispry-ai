#!/usr/bin/env node
// Synth and deploy entry. Does not create resources until `cdk deploy`.

import * as cdk from "aws-cdk-lib";
import { IsprySiteStack } from "./stack.js";

const app = new cdk.App();
const githubRepo = String(app.node.tryGetContext("githubRepo") || "");

new IsprySiteStack(app, "IsprySite", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: "us-east-2",
  },
  description: "iSpry site on S3, CloudFront, and Lambda. Eligible AWS services only. Does not by itself make the practice compliant.",
  githubRepo,
  domainName: String(app.node.tryGetContext("domain") || ""),
  certificateArn: String(app.node.tryGetContext("certificateArn") || ""),
  githubOidcProviderArn: String(app.node.tryGetContext("githubOidcProviderArn") || ""),
});
