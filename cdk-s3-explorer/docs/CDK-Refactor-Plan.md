# CDK Refactor Plan: Unify Infrastructure and Frontend Deployment

## Background
- Current `S3ExplorerStack` provisions infrastructure (S3 buckets, CloudFront, Cognito, CloudTrail, IAM).
- Static web assets are published via `deploy-web-app.sh`, which:
  - Reads CloudFormation outputs to inject IDs into `web-app/public/app.js`.
  - Uploads built assets to the web bucket.
  - Updates Cognito callback URLs and S3 CORS.
  - Invalidates CloudFront.
- This split allows rapid UI updates but diverges from AWS best practices for IaC-driven deployments and introduces operational drift.

## Objectives
1. Single CDK deployment handles both infrastructure and frontend artifact publishing.
2. Remove shell script dependency and inline CloudFormation output lookups.
3. Preserve secure defaults (OAC, least privilege IAM, encrypted buckets).
4. Support environment-specific configuration via CDK context or parameters.
5. Maintain auditability and repeatability (all changes via `cdk deploy`).

## Proposed Architecture Changes

### 1. Bundle Frontend with CDK Assets
- Use `aws_s3_deployment.BucketDeployment` with `Source.asset('./web-app/public')`.
- Introduce a build step (optional): integrate `cdk.json` context hook or npm script to build the web app before synth.
- Configure `destinationBucket` to `webBucket` with cache-control as needed.
- Trigger CloudFront invalidation via `distributionPaths` within `BucketDeployment`.

### 2. Configuration Injection via CDK
- Generate a JSON config file during deployment using `Source.data` or `Asset` transformation:
  - e.g., create `config.json` with stack outputs and include in `BucketDeployment`.
  - Update frontend app to fetch `config.json` instead of hard-coded placeholders.
- Alternatively, emit `config.js` during synth using `Source.data` to avoid runtime fetch.

### 3. Cognito & CORS Updates in Stack
- Define callback/logout URLs within CDK constructs (already present) using `distribution.distributionDomainName`.
- Add explicit `CfnUserPoolClient` override or `Node.addDependency` to ensure CloudFront domain is available.
- Configure S3 bucket CORS rules directly in CDK using environment-specific allowed origins.

### 4. Remove Shell Script
- Remove `deploy-web-app.sh` once CDK handles asset deployment and configuration.
- Document deployment workflow: `npm run build:web && cdk deploy` (or integrate build in CDK synth).

### 5. Optional Enhancements
- Use `cdk-assets`/CodePipeline for CI-driven deployments.
- Externalize environment configuration using `cdk.json` context or SSM parameters.
- Add CDK Nag checks to enforce security best practices.

## Implementation Steps
1. **Frontend Config Refactor**
   - Modify `web-app/public/app.js` to load config from `/config.json`.
   - Provide default dev config for local testing.
2. **CDK Asset Deployment**
   - Add `config.json` generation (via `Source.jsonData` or a simple Node script run pre-synth).
   - Update `BucketDeployment` to include both static assets and generated config.
3. **Clean Up Script**
   - Remove placeholder outputs from `BucketDeployment` once real app is deployed.
   - Delete `deploy-web-app.sh` and related documentation references.
4. **Testing**
   - Run `npm run build:web` (if needed) and `cdk synth` to ensure template includes new assets.
   - Deploy to a sandbox stack and verify: authentication, CORS, CloudFront invalidation, config loading.
5. **Documentation**
   - Update README with new deployment flow.
   - Note dependency on Node build tools if bundling is required.

## Rollback Strategy
- Keep `deploy-web-app.sh` until new CDK flow is validated in non-prod.
- If deployment fails, redeploy previous stack version and restore script-based flow.

## Risks & Mitigations
- **Asset size**: Large bundles increase deployment time. Mitigate by pruning dev dependencies and enabling caching.
- **Config drift**: Removing script eliminates manual edits but requires disciplined release process; adopt CI/CD to automate.
- **Permissions**: Ensure CDK execution role can read local assets and deploy to S3/CloudFront (already required for stack updates).

## Outcome
- A single `cdk deploy` (or CI pipeline) provisions infrastructure and uploads the latest frontend, aligning with AWS IaC best practices and reducing operational complexity.
