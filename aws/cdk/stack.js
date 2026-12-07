// Why CDK: the site is CloudFront in front of S3 and a Lambda function URL,
// plus Scheduler, a GitHub OIDC role, and headers generated from vercel.json.
// That wiring is easier to keep correct here than in a long SAM template.
//
// Services are on the AWS HIPAA eligible list (S3, CloudFront, Lambda,
// EventBridge Scheduler, Systems Manager, KMS via the SSM key, CloudWatch
// Logs, IAM, and ACM when a certificate is attached). Confirm the current
// list in AWS Artifact when the BAA is accepted. This stack does not switch
// Spry off the Vercel AI Gateway and does not move Supabase, Stripe, or Resend.

import path from "node:path";
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as cdk from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import {
  immutablePathPatterns,
  shortSecurityHeaders,
  viewerRequestCode,
  viewerResponseCode,
} from "../edge.js";
import { SCHEDULES } from "../schedules.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function headerValue(name) {
  const hit = shortSecurityHeaders().find((header) => header.key.toLowerCase() === name);
  if (!hit) throw new Error(`vercel.json catch-all is missing ${name}`);
  return String(hit.value);
}

export class IsprySiteStack extends cdk.Stack {
  constructor(scope, id, props) {
    const {
      githubRepo,
      domainName = "",
      certificateArn = "",
      githubOidcProviderArn = "",
      ...stackProps
    } = props;
    super(scope, id, stackProps);

    if (!REPO_RE.test(String(githubRepo || ""))) {
      throw new Error("Pass --context githubRepo=OWNER/ispry-ai (the GitHub repository). No secret values.");
    }
    if (Boolean(domainName) !== Boolean(certificateArn)) {
      throw new Error("Pass both --context domain=ispry.ai and --context certificateArn=arn:aws:acm:us-east-1:...");
    }
    if (certificateArn && !certificateArn.startsWith("arn:aws:acm:us-east-1:")) {
      throw new Error("The CloudFront certificate must be in us-east-1.");
    }

    const bucket = new s3.Bucket(this, "Site", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // CJS so the AWS SDK's require("node:https") works. An ESM bundle throws
    // "Dynamic require of node:https is not supported" on cold start.
    const bundling = {
      format: nodejs.OutputFormat.CJS,
      target: "node22",
      minify: false,
      sourceMap: false,
      externalModules: [],
      forceDockerBundling: false,
    };
    const shared = {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      entry: path.join(repoRoot, "aws/lambda.js"),
      projectRoot: repoRoot,
      depsLockFilePath: path.join(repoRoot, "package-lock.json"),
      environment: { ISPRY_SSM_PREFIX: "/ispry/" },
      bundling,
    };

    const apiFn = new nodejs.NodejsFunction(this, "Api", {
      ...shared,
      handler: "streamHandler",
      timeout: cdk.Duration.seconds(60),
      memorySize: 512,
      description: "iSpry /api routes. Streams Spry replies. Reads parameters under /ispry/.",
      logGroup: new logs.LogGroup(this, "ApiLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });
    const cronFn = new nodejs.NodejsFunction(this, "Cron", {
      ...shared,
      handler: "handler",
      timeout: cdk.Duration.seconds(20),
      memorySize: 256,
      description: "iSpry scheduled jobs. Same api/ handlers, buffered.",
      logGroup: new logs.LogGroup(this, "CronLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });

    const ssmRead = new iam.PolicyStatement({
      actions: ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"],
      resources: [
        `arn:aws:ssm:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:parameter/ispry`,
        `arn:aws:ssm:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:parameter/ispry/*`,
      ],
    });
    const kmsDecrypt = new iam.PolicyStatement({
      actions: ["kms:Decrypt"],
      resources: ["*"],
      conditions: {
        StringEquals: {
          "kms:ViaService": `ssm.${cdk.Aws.REGION}.amazonaws.com`,
        },
      },
    });
    for (const fn of [apiFn, cronFn]) {
      fn.addToRolePolicy(ssmRead);
      fn.addToRolePolicy(kmsDecrypt);
    }

    // IAM signing on the function URL replaces the viewer's Authorization header
    // (the Supabase sign-in token) and rejects POST bodies that do not carry
    // x-amz-content-sha256. Browsers, Stripe, and Akute do not send that hash.
    // CloudFront injects a random secret instead. The API refuses a function
    // URL call that does not have it. Scheduled jobs invoke Lambda directly.
    const edgeSecret = new secretsmanager.Secret(this, "EdgeSecret", {
      description: "Added by CloudFront. The API rejects function URL calls that omit it.",
      generateSecretString: { excludePunctuation: true, passwordLength: 48 },
    });
    const edgeSecretValue = edgeSecret.secretValue.unsafeUnwrap();
    apiFn.addEnvironment("ISPRY_EDGE_SECRET", edgeSecretValue);
    apiFn.addEnvironment("ISPRY_REQUIRE_EDGE_SECRET", "1");

    const fnUrl = apiFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
      invokeMode: lambda.InvokeMode.RESPONSE_STREAM,
    });

    const pagesCache = new cloudfront.CachePolicy(this, "Pages", {
      comment: "HTML and other non-immutable files. Deploys also invalidate /*.",
      defaultTtl: cdk.Duration.seconds(60),
      maxTtl: cdk.Duration.hours(1),
      minTtl: cdk.Duration.seconds(0),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.all(),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });
    const assetCache = new cloudfront.CachePolicy(this, "Immutable", {
      comment: "Paths vercel.json marks immutable.",
      defaultTtl: cdk.Duration.days(365),
      maxTtl: cdk.Duration.days(365),
      minTtl: cdk.Duration.days(1),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.all(),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      comment: "Short security headers from vercel.json. The CSP is too long for this policy.",
      securityHeadersBehavior: {
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        strictTransportSecurity: {
          accessControlMaxAge: cdk.Duration.seconds(63072000),
          includeSubdomains: true,
          preload: true,
          override: true,
        },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: "Permissions-Policy", value: headerValue("permissions-policy"), override: true },
        ],
      },
    });

    const staticRequest = new cloudfront.Function(this, "StaticRequest", {
      comment: "Redirects and 404 routing from vercel.json and public/.",
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(viewerRequestCode(syncPublicPaths())),
    });
    const responseHeaders = new cloudfront.Function(this, "ResponseHeaders", {
      comment: "CSP, cache, and robots headers from vercel.json.",
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(viewerResponseCode()),
    });

    const staticFunctions = [
      { function: staticRequest, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
      { function: responseHeaders, eventType: cloudfront.FunctionEventType.VIEWER_RESPONSE },
    ];
    const s3Origin = origins.S3BucketOrigin.withOriginAccessControl(bucket);
    const staticBehavior = {
      origin: s3Origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD,
      compress: true,
      responseHeadersPolicy: securityHeaders,
      functionAssociations: [...staticFunctions],
    };

    const distribution = new cloudfront.Distribution(this, "Cdn", {
      comment: "iSpry",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      enableIpv6: true,
      minimumProtocolVersion: certificateArn ? cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021 : undefined,
      domainNames: domainName ? [domainName, `www.${domainName}`] : undefined,
      certificate: certificateArn ? acm.Certificate.fromCertificateArn(this, "Cert", certificateArn) : undefined,
      defaultRootObject: "index.html",
      defaultBehavior: {
        ...staticBehavior,
        cachePolicy: pagesCache,
      },
      additionalBehaviors: {
        "/api/*": {
          origin: new origins.FunctionUrlOrigin(fnUrl, {
            customHeaders: { "X-Ispry-Edge-Secret": edgeSecretValue },
            readTimeout: cdk.Duration.seconds(60),
            responseCompletionTimeout: cdk.Duration.seconds(60),
            connectionTimeout: cdk.Duration.seconds(10),
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          // Forwards every viewer header except Host, plus CloudFront-Viewer-* (the viewer IP).
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeaders,
          functionAssociations: [
            { function: responseHeaders, eventType: cloudfront.FunctionEventType.VIEWER_RESPONSE },
          ],
          compress: true,
        },
        ...Object.fromEntries(immutablePathPatterns().map((pattern) => [pattern, {
          ...staticBehavior,
          cachePolicy: assetCache,
        }])),
      },
    });

    new s3deploy.BucketDeployment(this, "SiteFiles", {
      sources: [s3deploy.Source.asset(path.join(repoRoot, "public"))],
      destinationBucket: bucket,
      distribution,
      distributionPaths: ["/*"],
      prune: true,
      memoryLimit: 256,
    });

    const invokeRole = new iam.Role(this, "SchedulerInvoke", {
      assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
      description: "Lets EventBridge Scheduler call the cron Lambda.",
    });
    cronFn.grantInvoke(invokeRole);
    for (const job of SCHEDULES) {
      const slug = job.path.replace(/^\/api\//, "").replace(/[^a-z0-9-]/g, "");
      new scheduler.CfnSchedule(this, `Cron${slug}`, {
        name: `ispry-${slug}`,
        description: `${job.path} on the vercel.json schedule ${job.schedule} (UTC).`,
        flexibleTimeWindow: { mode: "OFF" },
        scheduleExpression: job.cron,
        scheduleExpressionTimezone: "UTC",
        target: {
          arn: cronFn.functionArn,
          roleArn: invokeRole.roleArn,
          input: JSON.stringify({ source: "aws.events", ispryPath: job.path }),
          retryPolicy: { maximumRetryAttempts: 2 },
        },
      });
    }

    const provider = githubOidcProviderArn
      ? iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, "GitHubOidc", githubOidcProviderArn)
      : new iam.OpenIdConnectProvider(this, "GitHubOidc", {
          url: "https://token.actions.githubusercontent.com",
          clientIds: ["sts.amazonaws.com"],
        });
    const deployRole = new iam.Role(this, "GitHubDeploy", {
      roleName: "ispry-github-deploy",
      description: "GitHub Actions deploy for this site. No long-lived access keys.",
      assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": `repo:${githubRepo}:ref:refs/heads/cursor/ispry-ai-site`,
        },
      }),
    });
    deployRole.addToPolicy(new iam.PolicyStatement({
      actions: ["sts:AssumeRole"],
      resources: [`arn:aws:iam::${cdk.Aws.ACCOUNT_ID}:role/cdk-hnb659fds-*`],
    }));

    new cdk.CfnOutput(this, "DistributionDomain", { value: distribution.distributionDomainName });
    new cdk.CfnOutput(this, "DistributionId", { value: distribution.distributionId });
    new cdk.CfnOutput(this, "SiteBucketName", { value: bucket.bucketName });
    new cdk.CfnOutput(this, "GitHubDeployRoleArn", { value: deployRole.roleArn });
    new cdk.CfnOutput(this, "ParameterPrefix", { value: "/ispry/" });
    new cdk.CfnOutput(this, "PublicUrl", {
      value: domainName ? `https://${domainName}` : `https://${distribution.distributionDomainName}`,
    });
  }
}

function syncPublicPaths() {
  const dir = path.join(repoRoot, "public");
  const out = [];
  const walk = (current, base) => {
    for (const name of readdirSync(current)) {
      const abs = path.join(current, name);
      const rel = `${base}/${name}`;
      if (statSync(abs).isDirectory()) walk(abs, rel);
      else out.push(rel);
    }
  };
  walk(dir, "");
  out.sort();
  return out;
}
