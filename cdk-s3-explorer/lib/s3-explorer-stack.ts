import * as cdk from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as cloudfront_origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as custom_resources from 'aws-cdk-lib/custom-resources';
import * as path from 'path';
import * as fs from 'fs';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import { Construct } from 'constructs';

export interface S3ExplorerStackProps extends cdk.StackProps {
  // No external IDP configuration needed for native Cognito
}

export class S3ExplorerStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: S3ExplorerStackProps) {
    super(scope, id, props);

    // S3 bucket for storing uploaded files (with versioning and encryption)
    const dataBucket = new s3.Bucket(this, 'DataBucket', {
      bucketName: `s3-explorer-data-${this.account}-${this.region}`,
      versioned: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [{
        noncurrentVersionExpiration: cdk.Duration.days(30)
      }]
    });

    // S3 bucket for hosting the web application with public read access
    const webBucket = new s3.Bucket(this, 'WebBucket', {
      bucketName: `s3-explorer-web-${this.account}-${this.region}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true
    });

    // S3BucketOrigin automatically creates Origin Access Identity and grants permissions

    // CloudTrail for audit logging
    const trail = new cloudtrail.Trail(this, 'S3ExplorerTrail', {
      trailName: 's3-explorer-audit-trail',
      sendToCloudWatchLogs: true,
      includeGlobalServiceEvents: false,
      isMultiRegionTrail: false
    });

    // Add S3 data events for the data bucket
    trail.addS3EventSelector([{
      bucket: dataBucket,
      objectPrefix: '',
    }], {
      readWriteType: cloudtrail.ReadWriteType.ALL,
      includeManagementEvents: false
    });

    // Create Origin Access Control for CloudFront to access private S3 data bucket
    const webBucketOac = new cloudfront.CfnOriginAccessControl(this, 'WebBucketOAC', {
      originAccessControlConfig: {
        name: 's3-explorer-web-oac',
        originAccessControlOriginType: 's3',
        signingBehavior: 'always',
        signingProtocol: 'sigv4',
        description: 'Origin Access Control for S3 Explorer web bucket'
      }
    });

    const dataBucketOac = new cloudfront.CfnOriginAccessControl(this, 'DataBucketOAC', {
      originAccessControlConfig: {
        name: 's3-explorer-data-oac',
        originAccessControlOriginType: 's3',
        signingBehavior: 'always',
        signingProtocol: 'sigv4',
        description: 'Origin Access Control for S3 Explorer S3 origins'
      }
    });

    // CloudFront distribution for HTTPS support with dual origins
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: cloudfront_origins.S3BucketOrigin.withOriginAccessControl(webBucket, {
          originAccessControl: cloudfront.S3OriginAccessControl.fromOriginAccessControlId(this, 'WebBucketOACRef', webBucketOac.getAtt('Id').toString())
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED
      },
      additionalBehaviors: {
        'files/*': {
          origin: cloudfront_origins.S3BucketOrigin.withOriginAccessControl(dataBucket, {
            originAccessControl: cloudfront.S3OriginAccessControl.fromOriginAccessControlId(this, 'DataBucketFilesOACRef', dataBucketOac.getAtt('Id').toString())
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED
        }
      },
      errorResponses: [{
        httpStatus: 404,
        responseHttpStatus: 200,
        responsePagePath: '/index.html'
      }, {
        httpStatus: 403,
        responseHttpStatus: 200,
        responsePagePath: '/index.html'
      }]
    });

    webBucket.addToResourcePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
      actions: ['s3:GetObject'],
      resources: [`${webBucket.bucketArn}/*`],
      conditions: {
        StringEquals: {
          'AWS:SourceArn': `arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`
        }
      }
    }));

    // Cognito User Pool with proper hosted UI configuration
    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: 's3-explorer-users',
      selfSignUpEnabled: false,
      signInAliases: {
        email: true
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY, // Enable email-based recovery for hosted UI
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false
      },
      removalPolicy: cdk.RemovalPolicy.DESTROY
    });

    // Configure user pool for native Cognito authentication with enhanced security

    // User Pool Client with proper hosted UI configuration
    const userPoolClient = new cognito.UserPoolClient(this, 'UserPoolClient', {
      userPool,
      generateSecret: false,
      preventUserExistenceErrors: true, // Security best practice: prevent user enumeration
      supportedIdentityProviders: [
        cognito.UserPoolClientIdentityProvider.COGNITO
      ],
      // OAuth configuration for hosted UI - removed conflicting authFlows
      oAuth: {
        flows: {
          authorizationCodeGrant: true
        },
        scopes: [
          cognito.OAuthScope.OPENID,
          cognito.OAuthScope.EMAIL,
          cognito.OAuthScope.PROFILE
        ],
        callbackUrls: [
          `https://${distribution.distributionDomainName}/callback`
        ],
        logoutUrls: [
          `https://${distribution.distributionDomainName}/`
        ]
      }
    });

    // Cognito Domain
    const cognitoDomain = new cognito.UserPoolDomain(this, 'CognitoDomain', {
      userPool,
      cognitoDomain: {
        domainPrefix: `s3-explorer-${this.account}`
      }
    });

    // Identity Pool
    const identityPool = new cognito.CfnIdentityPool(this, 'IdentityPool', {
      identityPoolName: 's3-explorer-identity-pool',
      allowUnauthenticatedIdentities: false,
      cognitoIdentityProviders: [{
        clientId: userPoolClient.userPoolClientId,
        providerName: userPool.userPoolProviderName
      }]
    });

    // IAM role for authenticated users
    const authenticatedRole = new iam.Role(this, 'AuthenticatedRole', {
      assumedBy: new iam.FederatedPrincipal(
        'cognito-identity.amazonaws.com',
        {
          'StringEquals': {
            'cognito-identity.amazonaws.com:aud': identityPool.ref
          },
          'ForAnyValue:StringLike': {
            'cognito-identity.amazonaws.com:amr': 'authenticated'
          }
        },
        'sts:AssumeRoleWithWebIdentity'
      ),
      description: 'Role for authenticated S3 Explorer users'
    });

    // Grant S3 permissions to authenticated role
    dataBucket.grantRead(authenticatedRole);
    dataBucket.grantPut(authenticatedRole);
    // Note: rename operations in S3 are copy+delete, so we need these permissions
    authenticatedRole.addToPolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        's3:DeleteObject',
        's3:PutObjectAcl',
        's3:GetObjectAcl',
        's3:ListBucketVersions'
      ],
      resources: [
        dataBucket.bucketArn,
        `${dataBucket.bucketArn}/*`
      ]
    }));

    // OAC permissions are automatically handled by S3BucketOrigin.withOriginAccessControl()

    // Attach role to identity pool
    new cognito.CfnIdentityPoolRoleAttachment(this, 'IdentityPoolRoleAttachment', {
      identityPoolId: identityPool.ref,
      roles: {
        'authenticated': authenticatedRole.roleArn
      }
    });

    const webAppPath = path.resolve(__dirname, '../web-app/public');
    if (!fs.existsSync(webAppPath)) {
      throw new Error(`Web app assets not found at ${webAppPath}. Please run the web build before deployment.`);
    }

    const frontendConfig = {
      region: this.region,
      userPoolId: userPool.userPoolId,
      userPoolClientId: userPoolClient.userPoolClientId,
      identityPoolId: identityPool.ref,
      dataBucketName: dataBucket.bucketName,
      cognitoDomain: `https://${cognitoDomain.domainName}.auth.${this.region}.amazoncognito.com`,
      cloudfrontDomainName: distribution.distributionDomainName
    };

    const deploymentSources: s3deploy.ISource[] = [
      s3deploy.Source.asset(webAppPath),
      s3deploy.Source.jsonData('config.json', frontendConfig)
    ];

    new s3deploy.BucketDeployment(this, 'DeployWebsite', {
      sources: deploymentSources,
      destinationBucket: webBucket,
      distribution,
      distributionPaths: ['/*'],
      retainOnDelete: false,
      memoryLimit: 512
    });

    new custom_resources.AwsCustomResource(this, 'DataBucketCorsUpdate', {
      onUpdate: {
        service: 'S3',
        action: 'putBucketCors',
        parameters: {
          Bucket: dataBucket.bucketName,
          CORSConfiguration: {
            CORSRules: [{
              AllowedMethods: ['GET', 'PUT', 'POST', 'DELETE', 'HEAD'],
              AllowedOrigins: [`https://${distribution.distributionDomainName}`],
              AllowedHeaders: ['*'],
              ExposeHeaders: ['ETag', 'x-amz-version-id'],
              MaxAgeSeconds: 3000
            }]
          }
        },
        physicalResourceId: custom_resources.PhysicalResourceId.of(`DataBucketCors-${this.stackName}`)
      },
      policy: custom_resources.AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({
          actions: ['s3:PutBucketCors'],
          resources: [dataBucket.bucketArn]
        })
      ])
    });

    // CloudFront URL output
    new cdk.CfnOutput(this, 'CloudFrontURL', {
      value: `https://${distribution.distributionDomainName}`,
      description: 'CloudFront distribution URL with HTTPS support'
    });

    new cdk.CfnOutput(this, 'UserPoolId', {
      value: userPool.userPoolId,
      description: 'Cognito User Pool ID'
    });

    new cdk.CfnOutput(this, 'UserPoolClientId', {
      value: userPoolClient.userPoolClientId,
      description: 'Cognito User Pool Client ID'
    });

    new cdk.CfnOutput(this, 'IdentityPoolId', {
      value: identityPool.ref,
      description: 'Cognito Identity Pool ID'
    });

    new cdk.CfnOutput(this, 'DataBucketName', {
      value: dataBucket.bucketName,
      description: 'S3 bucket for storing uploaded files'
    });

    new cdk.CfnOutput(this, 'CloudFrontDomainName', {
      value: distribution.distributionDomainName,
      description: 'CloudFront distribution domain name for accessing files'
    });

    new cdk.CfnOutput(this, 'HostedUIDomain', {
      value: `https://${cognitoDomain.domainName}.auth.${this.region}.amazoncognito.com`,
      description: 'Cognito hosted UI domain'
    });

    new cdk.CfnOutput(this, 'UserPoolDomain', {
      value: `https://${cognitoDomain.domainName}.auth.${this.region}.amazoncognito.com`,
      description: 'Cognito User Pool domain for authentication'
    });
  }
}
